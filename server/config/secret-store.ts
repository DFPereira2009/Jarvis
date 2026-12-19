import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface StoredSecretRecord {
  cipher: 'aes-256-gcm-v1';
  iv: string;
  tag: string;
  data: string;
  updatedAt: string;
  hint: string;
}

interface SecretVaultFile {
  version: 1;
  secrets: Record<string, StoredSecretRecord>;
}

export interface SecretMetadata {
  key: string;
  configured: boolean;
  hint: string | null;
  updatedAt: string | null;
}

function deriveLocalKey(vaultPath: string): Buffer {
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

function buildSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

/**
 * Local secret store keeping sensitive credentials (printer API keys, AI keys, pairing secrets)
 * out of config files, git, installers, and frontend JSON responses.
 */
export class SecretStore {
  public readonly vaultPath: string;
  private cache: SecretVaultFile;

  constructor(secretsFilePath: string) {
    this.vaultPath = path.resolve(secretsFilePath);
    this.cache = this.load();
  }

  private ensureDir(): void {
    const dir = path.dirname(this.vaultPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private load(): SecretVaultFile {
    try {
      if (fs.existsSync(this.vaultPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.vaultPath, 'utf-8')) as Partial<SecretVaultFile>;
        if (parsed && parsed.version === 1 && parsed.secrets && typeof parsed.secrets === 'object') {
          return { version: 1, secrets: parsed.secrets };
        }
      }
    } catch {
      // Corrupt vault resets cleanly without leaking anything
    }
    return { version: 1, secrets: {} };
  }

  private persist(): void {
    this.ensureDir();
    const tmp = `${this.vaultPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.cache, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmp, this.vaultPath);
    try {
      fs.chmodSync(this.vaultPath, 0o600);
    } catch {
      // chmod may be a no-op on Windows NTFS
    }
  }

  public setSecret(key: string, plainValue: string): SecretMetadata {
    const trimmed = plainValue.trim();
    if (!trimmed) {
      this.deleteSecret(key);
      return { key, configured: false, hint: null, updatedAt: null };
    }

    const aesKey = deriveLocalKey(this.vaultPath);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
    const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const updatedAt = new Date().toISOString();
    const hint = buildSecretHint(trimmed);

    this.cache.secrets[key] = {
      cipher: 'aes-256-gcm-v1',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
      updatedAt,
      hint,
    };
    this.persist();
    return { key, configured: true, hint, updatedAt };
  }

  public getSecret(key: string): string | null {
    const rec = this.cache.secrets[key];
    if (!rec) return null;
    try {
      const aesKey = deriveLocalKey(this.vaultPath);
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        aesKey,
        Buffer.from(rec.iv, 'base64')
      );
      decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
      const dec = Buffer.concat([
        decipher.update(Buffer.from(rec.data, 'base64')),
        decipher.final(),
      ]);
      return dec.toString('utf8');
    } catch {
      return null;
    }
  }

  public deleteSecret(key: string): boolean {
    if (!(key in this.cache.secrets)) return false;
    delete this.cache.secrets[key];
    this.persist();
    return true;
  }

  public getMetadata(key: string): SecretMetadata {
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
    return Object.keys(this.cache.secrets).map((k) => this.getMetadata(k));
  }
}
