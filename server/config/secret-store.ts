import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createWindowsDpapiProvider,
  restrictFileAcl,
  type DpapiProvider,
  type FileAclApplier,
} from '../auth';

export type SecretStoreStatus =
  | 'ok'
  | 'missing'
  | 'corrupt'
  | 'unreadable'
  | 'dpapi_unavailable'
  | 'key_missing';

export type SecretKeyProtection = 'env' | 'dpapi-current-user' | 'local-key-file';

interface StoredSecretRecord {
  cipher: 'aes-256-gcm-v1' | 'aes-256-gcm-v2';
  iv: string;
  tag: string;
  data: string;
  updatedAt: string;
  hint: string;
}

interface SecretVaultFileV1 {
  version: 1;
  secrets: Record<string, StoredSecretRecord>;
}

interface SecretVaultFileV2 {
  version: 2;
  keyProtection: SecretKeyProtection;
  wrappedKey?: string;
  secrets: Record<string, StoredSecretRecord>;
}

type SecretVaultFile = SecretVaultFileV1 | SecretVaultFileV2;

export interface SecretMetadata {
  key: string;
  configured: boolean;
  hint: string | null;
  updatedAt: string | null;
}

export interface SecretStoreOptions {
  dpapiProvider?: DpapiProvider;
  aclApplier?: FileAclApplier;
}

function buildSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

function deriveLegacyV1Key(vaultPath: string): Buffer {
  const custom = process.env.JARVIS_SECRET_KEY;
  if (custom && custom.trim()) {
    return crypto.createHash('sha256').update(custom.trim()).digest();
  }
  const machineMaterial = [
    os.hostname(),
    os.userInfo().username,
    process.platform,
    path.dirname(vaultPath),
  ].join('|');
  return crypto.scryptSync(machineMaterial, 'jarvis-local-vault-salt-v1', 32);
}

function deriveEnvMasterKey(): Buffer | null {
  const custom = process.env.JARVIS_SECRET_KEY;
  if (custom && custom.trim()) {
    return crypto.createHash('sha256').update(custom.trim()).digest();
  }
  return null;
}

function isValidSecretRecord(value: unknown): value is StoredSecretRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    (rec.cipher === 'aes-256-gcm-v1' || rec.cipher === 'aes-256-gcm-v2') &&
    typeof rec.iv === 'string' &&
    rec.iv.length > 0 &&
    typeof rec.tag === 'string' &&
    rec.tag.length > 0 &&
    typeof rec.data === 'string' &&
    typeof rec.updatedAt === 'string' &&
    typeof rec.hint === 'string'
  );
}

function isValidSecretsMap(value: unknown): value is Record<string, StoredSecretRecord> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return false;
    if (!isValidSecretRecord(v)) return false;
  }
  return true;
}

function writeFileSecureAtomic(
  targetPath: string,
  content: string,
  aclApplier: FileAclApplier
): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    aclApplier(dir, true);
  }
  const tmp = `${targetPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  try {
    // Pre-create with restricted permissions and apply NTFS ACL BEFORE writing bytes
    const fd = fs.openSync(tmp, 'wx', 0o600);
    fs.closeSync(fd);
    const tmpAcl = aclApplier(tmp, false);
    if (process.platform === 'win32' && !tmpAcl.ok) {
      throw new Error(tmpAcl.error || 'Failed to apply restricted Windows ACL before writing secret file.');
    }
    fs.writeFileSync(tmp, content, { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmp, targetPath);
    aclApplier(targetPath, false);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // Best-effort temp cleanup
    }
    throw err;
  }
}

function encryptValue(plain: string, key: Buffer, cipherVersion: 'aes-256-gcm-v2'): {
  iv: string;
  tag: string;
  data: string;
  cipher: 'aes-256-gcm-v2';
} {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    cipher: cipherVersion,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptRecord(rec: StoredSecretRecord, key: Buffer): string {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(rec.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(rec.data, 'base64')),
    decipher.final(),
  ]);
  return dec.toString('utf8');
}

/**
 * Local secret store keeping sensitive credentials (printer API keys, AI keys, search tokens)
 * encrypted with a CSPRNG master key protected by Windows DPAPI CurrentUser when available,
 * or a sibling 0o600 / NTFS-ACL-restricted key file on other platforms.
 *
 * Fails closed on corruption, missing key material, or DPAPI unavailability so damaged vaults
 * are never silently reset or overwritten.
 */
export class SecretStore {
  public readonly vaultPath: string;
  public readonly keyFilePath: string;
  private readonly dpapiProvider: DpapiProvider;
  private readonly aclApplier: FileAclApplier;
  private status: SecretStoreStatus = 'missing';
  private loadError: string | null = null;
  private masterKey: Buffer | null = null;
  private cache: SecretVaultFile;

  constructor(secretsFilePath: string, options: SecretStoreOptions = {}) {
    this.vaultPath = path.resolve(secretsFilePath);
    this.keyFilePath = `${this.vaultPath}.key`;
    this.dpapiProvider = options.dpapiProvider ?? createWindowsDpapiProvider();
    this.aclApplier = options.aclApplier ?? restrictFileAcl;
    this.cache = this.load();
  }

  public getStatus(): SecretStoreStatus {
    return this.status;
  }

  public getError(): string | null {
    return this.loadError;
  }

  public isHealthy(): boolean {
    return this.status === 'ok' || this.status === 'missing';
  }

  public getKeyProtection(): SecretKeyProtection | 'legacy-v1' {
    return this.cache.version === 2 ? this.cache.keyProtection : 'legacy-v1';
  }

  private assertWritable(): void {
    if (!this.isHealthy()) {
      throw new Error(
        `Secret store is locked (${this.status}): ${this.loadError ?? 'Refusing to overwrite vault.'}`
      );
    }
  }

  private load(): SecretVaultFile {
    if (!fs.existsSync(this.vaultPath)) {
      this.status = 'missing';
      this.loadError = null;
      this.masterKey = null;
      return { version: 2, keyProtection: 'local-key-file', secrets: {} };
    }

    let raw: string;
    try {
      raw = fs.readFileSync(this.vaultPath, 'utf-8');
    } catch (err) {
      this.status = 'unreadable';
      this.loadError = err instanceof Error ? err.message : 'Unable to read secret vault file.';
      return { version: 2, keyProtection: 'local-key-file', secrets: {} };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.status = 'corrupt';
      this.loadError = 'Secret vault contains invalid JSON; refusing to reset or overwrite.';
      return { version: 2, keyProtection: 'local-key-file', secrets: {} };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.status = 'corrupt';
      this.loadError = 'Secret vault root structure is invalid.';
      return { version: 2, keyProtection: 'local-key-file', secrets: {} };
    }

    const obj = parsed as Record<string, unknown>;

    // Backward-compatible legacy v1 reader (for seamless read & migration to v2)
    if (obj.version === 1) {
      if (!isValidSecretsMap(obj.secrets)) {
        this.status = 'corrupt';
        this.loadError = 'Legacy v1 secret vault contains invalid secret entries.';
        return { version: 2, keyProtection: 'local-key-file', secrets: {} };
      }
      this.status = 'ok';
      this.loadError = null;
      this.masterKey = null;
      return { version: 1, secrets: { ...obj.secrets } };
    }

    if (obj.version !== 2 || !isValidSecretsMap(obj.secrets)) {
      this.status = 'corrupt';
      this.loadError = 'Unsupported or corrupt secret vault format.';
      return { version: 2, keyProtection: 'local-key-file', secrets: {} };
    }

    const protection = obj.keyProtection;
    if (
      protection !== 'env' &&
      protection !== 'dpapi-current-user' &&
      protection !== 'local-key-file'
    ) {
      this.status = 'corrupt';
      this.loadError = 'Secret vault has an invalid keyProtection mode.';
      return { version: 2, keyProtection: 'local-key-file', secrets: {} };
    }

    const vault: SecretVaultFileV2 = {
      version: 2,
      keyProtection: protection,
      wrappedKey: typeof obj.wrappedKey === 'string' ? obj.wrappedKey : undefined,
      secrets: { ...obj.secrets },
    };

    if (protection === 'env') {
      const envKey = deriveEnvMasterKey();
      if (!envKey) {
        this.status = 'key_missing';
        this.loadError = 'Secret vault requires JARVIS_SECRET_KEY environment variable.';
        return vault;
      }
      this.masterKey = envKey;
      this.status = 'ok';
      this.loadError = null;
      return vault;
    }

    if (protection === 'dpapi-current-user') {
      if (!vault.wrappedKey) {
        this.status = 'corrupt';
        this.loadError = 'DPAPI-protected secret vault is missing wrappedKey.';
        return vault;
      }
      if (!this.dpapiProvider.available()) {
        this.status = 'dpapi_unavailable';
        this.loadError = 'Windows DPAPI CurrentUser is unavailable; refusing to open or reset vault.';
        return vault;
      }
      try {
        const unwrappedB64 = this.dpapiProvider.unprotect(vault.wrappedKey);
        const keyBuf = Buffer.from(unwrappedB64, 'base64');
        if (keyBuf.length !== 32) {
          this.status = 'corrupt';
          this.loadError = 'Unwrapped DPAPI master key has unexpected length.';
          return vault;
        }
        this.masterKey = keyBuf;
        this.status = 'ok';
        this.loadError = null;
        return vault;
      } catch (err) {
        this.status = 'unreadable';
        this.loadError = err instanceof Error ? err.message : 'Failed to unwrap DPAPI master key.';
        return vault;
      }
    }

    // protection === 'local-key-file'
    if (!fs.existsSync(this.keyFilePath)) {
      this.status = 'key_missing';
      this.loadError = 'Local vault key file is missing; refusing to reset or overwrite.';
      return vault;
    }
    try {
      const keyRaw = fs.readFileSync(this.keyFilePath, 'utf-8').trim();
      const keyBuf = Buffer.from(keyRaw, 'base64');
      if (keyBuf.length !== 32) {
        this.status = 'corrupt';
        this.loadError = 'Local vault key file is corrupt or wrong length.';
        return vault;
      }
      this.masterKey = keyBuf;
      this.status = 'ok';
      this.loadError = null;
      return vault;
    } catch (err) {
      this.status = 'unreadable';
      this.loadError = err instanceof Error ? err.message : 'Unable to read local vault key file.';
      return vault;
    }
  }

  private ensureV2VaultKey(): { vault: SecretVaultFileV2; key: Buffer } {
    if (this.cache.version === 2 && this.masterKey && this.masterKey.length === 32 && this.status === 'ok') {
      return { vault: this.cache, key: this.masterKey };
    }

    // Check if env override is requested for a brand new vault
    const envKey = deriveEnvMasterKey();
    if (envKey) {
      const vault: SecretVaultFileV2 = {
        version: 2,
        keyProtection: 'env',
        secrets: {},
      };
      this.masterKey = envKey;
      return { vault, key: envKey };
    }

    // Prefer Windows DPAPI CurrentUser wrapping of a CSPRNG master key
    if (this.dpapiProvider.available()) {
      const key = crypto.randomBytes(32);
      const wrappedKey = this.dpapiProvider.protect(key.toString('base64'));
      const vault: SecretVaultFileV2 = {
        version: 2,
        keyProtection: 'dpapi-current-user',
        wrappedKey,
        secrets: {},
      };
      this.masterKey = key;
      return { vault, key };
    }

    // Fallback: CSPRNG 32-byte key stored in sibling restricted key file (0o600 / NTFS ACL)
    const key = crypto.randomBytes(32);
    writeFileSecureAtomic(this.keyFilePath, key.toString('base64'), this.aclApplier);
    const vault: SecretVaultFileV2 = {
      version: 2,
      keyProtection: 'local-key-file',
      secrets: {},
    };
    this.masterKey = key;
    return { vault, key };
  }

  private persist(vault: SecretVaultFileV2): void {
    writeFileSecureAtomic(this.vaultPath, JSON.stringify(vault, null, 2), this.aclApplier);
    this.cache = vault;
    this.status = 'ok';
    this.loadError = null;
  }

  /**
   * Migrates a legacy v1 vault (deterministic key derivation) to v2 (CSPRNG master key
   * protected via DPAPI CurrentUser or sibling ACL-restricted key file).
   */
  public migrateToV2(): { migrated: boolean; count: number } {
    this.assertWritable();
    if (this.cache.version !== 1) {
      return { migrated: false, count: 0 };
    }

    const legacyKey = deriveLegacyV1Key(this.vaultPath);
    const entries = Object.entries(this.cache.secrets);
    const decryptedEntries: Array<{ key: string; value: string; updatedAt: string; hint: string }> = [];

    for (const [k, rec] of entries) {
      try {
        const plain = decryptRecord(rec, legacyKey);
        decryptedEntries.push({
          key: k,
          value: plain,
          updatedAt: rec.updatedAt,
          hint: rec.hint,
        });
      } catch {
        throw new Error(`Failed to decrypt legacy v1 secret "${k}" during migration; vault left untouched.`);
      }
    }

    const { vault, key: v2Key } = this.ensureV2VaultKey();
    for (const entry of decryptedEntries) {
      const enc = encryptValue(entry.value, v2Key, 'aes-256-gcm-v2');
      vault.secrets[entry.key] = {
        ...enc,
        updatedAt: entry.updatedAt,
        hint: entry.hint,
      };
    }

    this.persist(vault);
    return { migrated: true, count: decryptedEntries.length };
  }

  public setSecret(key: string, plainValue: string): SecretMetadata {
    this.assertWritable();
    const cleanKey = String(key ?? '').trim();
    if (!cleanKey || cleanKey === '__proto__' || cleanKey === 'constructor' || cleanKey === 'prototype') {
      throw new Error('Invalid secret key name.');
    }

    const trimmed = plainValue.trim();
    if (!trimmed) {
      this.deleteSecret(cleanKey);
      return { key: cleanKey, configured: false, hint: null, updatedAt: null };
    }

    if (this.cache.version === 1) {
      this.migrateToV2();
    }

    const { vault, key: aesKey } = this.ensureV2VaultKey();
    const updatedAt = new Date().toISOString();
    const hint = buildSecretHint(trimmed);
    const enc = encryptValue(trimmed, aesKey, 'aes-256-gcm-v2');

    vault.secrets[cleanKey] = {
      ...enc,
      updatedAt,
      hint,
    };
    this.persist(vault);
    return { key: cleanKey, configured: true, hint, updatedAt };
  }

  public getSecret(key: string): string | null {
    if (!this.isHealthy() || this.status === 'missing') return null;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return null;
    const rec = Object.prototype.hasOwnProperty.call(this.cache.secrets, key)
      ? this.cache.secrets[key]
      : undefined;
    if (!rec) return null;

    try {
      const aesKey =
        this.cache.version === 1 ? deriveLegacyV1Key(this.vaultPath) : this.masterKey;
      if (!aesKey) return null;
      return decryptRecord(rec, aesKey);
    } catch {
      return null;
    }
  }

  public deleteSecret(key: string): boolean {
    this.assertWritable();
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return false;
    if (!Object.prototype.hasOwnProperty.call(this.cache.secrets, key)) return false;

    if (this.cache.version === 1) {
      this.migrateToV2();
    }
    if (this.cache.version !== 2) return false;
    if (!Object.prototype.hasOwnProperty.call(this.cache.secrets, key)) return false;

    const nextVault: SecretVaultFileV2 = {
      ...this.cache,
      secrets: { ...this.cache.secrets },
    };
    delete nextVault.secrets[key];
    this.persist(nextVault);
    return true;
  }

  public getMetadata(key: string): SecretMetadata {
    if (
      !this.isHealthy() ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      !Object.prototype.hasOwnProperty.call(this.cache.secrets, key)
    ) {
      return { key, configured: false, hint: null, updatedAt: null };
    }
    const rec = this.cache.secrets[key];
    if (!rec) return { key, configured: false, hint: null, updatedAt: null };
    return {
      key,
      configured: true,
      hint: rec.hint,
      updatedAt: rec.updatedAt,
    };
  }

  public listMetadata(): SecretMetadata[] {
    if (!this.isHealthy()) return [];
    return Object.keys(this.cache.secrets).map((k) => this.getMetadata(k));
  }
}
