const { EventEmitter } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');

const VALID_AUDIO_FLOWS = new Set(['render', 'capture']);

function validateAudioFlow(flow) {
  if (typeof flow !== 'string' || !VALID_AUDIO_FLOWS.has(flow)) {
    return { valid: false, error: 'Audio flow must be "render" or "capture".' };
  }
  return { valid: true, value: flow };
}

function validateVolumePct(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { valid: false, error: 'Volume must be a finite number between 0 and 100.' };
  }
  if (value < 0 || value > 100) {
    return { valid: false, error: 'Volume must be between 0 and 100.' };
  }
  return { valid: true, value: Math.round(value) };
}

function validateBooleanFlag(value, fieldName = 'Flag') {
  if (typeof value !== 'boolean') {
    return { valid: false, error: `${fieldName} must be a boolean.` };
  }
  return { valid: true, value };
}

function validateAudioDeviceId(deviceId) {
  if (typeof deviceId !== 'string') {
    return { valid: false, error: 'Device ID must be a string.' };
  }
  const trimmed = deviceId.trim();
  if (!trimmed || trimmed.length > 256) {
    return { valid: false, error: 'Device ID must be between 1 and 256 characters.' };
  }
  if (!/^[a-zA-Z0-9.{}\-_:\\/@#=+]+$/.test(trimmed)) {
    return { valid: false, error: 'Device ID contains unsupported characters.' };
  }
  return { valid: true, value: trimmed };
}

function validateAudioSessionId(sessionId) {
  if (typeof sessionId !== 'string') {
    return { valid: false, error: 'Session ID must be a string.' };
  }
  const trimmed = sessionId.trim();
  if (!trimmed || trimmed.length > 512) {
    return { valid: false, error: 'Session ID must be between 1 and 512 characters.' };
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { valid: false, error: 'Session ID contains invalid control characters.' };
  }
  return { valid: true, value: trimmed };
}

function createEmptyCapabilities(overrides = {}) {
  return {
    enumerateDevices: false,
    masterVolume: false,
    masterMute: false,
    setDefaultPlayback: false,
    setDefaultRecording: false,
    perAppSessions: false,
    ...overrides,
  };
}

function createUnsupportedSnapshot(platform, reason, backend = 'unsupported') {
  return {
    supported: false,
    platform,
    backend,
    reason,
    updatedAt: new Date().toISOString(),
    playbackDevices: [],
    recordingDevices: [],
    master: null,
    sessions: [],
    capabilities: createEmptyCapabilities(),
  };
}

function normalizeSnapshot(raw, fallbackPlatform) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const playbackDevices = Array.isArray(safe.playbackDevices)
    ? safe.playbackDevices
        .filter((d) => d && typeof d.id === 'string' && typeof d.name === 'string')
        .map((d) => ({
          id: String(d.id),
          name: String(d.name),
          flow: 'render',
          isDefault: Boolean(d.isDefault),
          state:
            d.state === 'active' || d.state === 'disabled' || d.state === 'unplugged'
              ? d.state
              : 'unknown',
        }))
    : [];

  const recordingDevices = Array.isArray(safe.recordingDevices)
    ? safe.recordingDevices
        .filter((d) => d && typeof d.id === 'string' && typeof d.name === 'string')
        .map((d) => ({
          id: String(d.id),
          name: String(d.name),
          flow: 'capture',
          isDefault: Boolean(d.isDefault),
          state:
            d.state === 'active' || d.state === 'disabled' || d.state === 'unplugged'
              ? d.state
              : 'unknown',
        }))
    : [];

  const rawMaster = safe.master && typeof safe.master === 'object' ? safe.master : null;
  const master = rawMaster
    ? {
        deviceId: typeof rawMaster.deviceId === 'string' ? rawMaster.deviceId : null,
        deviceName: typeof rawMaster.deviceName === 'string' ? rawMaster.deviceName : null,
        volumePct:
          typeof rawMaster.volumePct === 'number' && Number.isFinite(rawMaster.volumePct)
            ? Math.max(0, Math.min(100, Math.round(rawMaster.volumePct)))
            : null,
        muted: typeof rawMaster.muted === 'boolean' ? rawMaster.muted : null,
      }
    : null;

  const sessions = Array.isArray(safe.sessions)
    ? safe.sessions
        .filter((s) => s && typeof s.id === 'string')
        .map((s) => ({
          id: String(s.id),
          pid: typeof s.pid === 'number' && Number.isFinite(s.pid) ? Math.max(0, Math.trunc(s.pid)) : 0,
          name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : 'Audio Session',
          displayName:
            typeof s.displayName === 'string' && s.displayName.trim()
              ? s.displayName.trim()
              : typeof s.name === 'string' && s.name.trim()
                ? s.name.trim()
                : 'Audio Session',
          volumePct:
            typeof s.volumePct === 'number' && Number.isFinite(s.volumePct)
              ? Math.max(0, Math.min(100, Math.round(s.volumePct)))
              : null,
          muted: typeof s.muted === 'boolean' ? s.muted : null,
          state: s.state === 'active' || s.state === 'inactive' || s.state === 'expired' ? s.state : 'active',
        }))
    : [];

  const caps = safe.capabilities && typeof safe.capabilities === 'object' ? safe.capabilities : {};

  return {
    supported: Boolean(safe.supported),
    platform: typeof safe.platform === 'string' ? safe.platform : fallbackPlatform,
    backend:
      safe.backend === 'windows-core-audio' ||
      safe.backend === 'linux-pulse' ||
      safe.backend === 'unsupported' ||
      safe.backend === 'browser-unavailable'
        ? safe.backend
        : 'unsupported',
    ...(typeof safe.reason === 'string' && safe.reason.trim() ? { reason: safe.reason.trim() } : {}),
    updatedAt: typeof safe.updatedAt === 'string' ? safe.updatedAt : new Date().toISOString(),
    playbackDevices,
    recordingDevices,
    master,
    sessions,
    capabilities: createEmptyCapabilities({
      enumerateDevices: Boolean(caps.enumerateDevices),
      masterVolume: Boolean(caps.masterVolume),
      masterMute: Boolean(caps.masterMute),
      setDefaultPlayback: Boolean(caps.setDefaultPlayback),
      setDefaultRecording: Boolean(caps.setDefaultRecording),
      perAppSessions: Boolean(caps.perAppSessions),
    }),
  };
}

function buildSnapshotFingerprint(snapshot) {
  return JSON.stringify({
    supported: snapshot.supported,
    backend: snapshot.backend,
    playbackDevices: snapshot.playbackDevices,
    recordingDevices: snapshot.recordingDevices,
    master: snapshot.master,
    sessions: snapshot.sessions,
    capabilities: snapshot.capabilities,
  });
}

const WINDOWS_CORE_AUDIO_PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$csSource = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace JarvisNativeAudio {
  public enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
  public enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }
  public enum AudioSessionState { Inactive = 0, Active = 1, Expired = 2 }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROPERTYKEY {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROPVARIANT {
    public ushort vt;
    public ushort wReserved1;
    public ushort wReserved2;
    public ushort wReserved3;
    public IntPtr ptr;
    public IntPtr ptr2;
  }

  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    int GetCount(out int cProps);
    int GetAt(int iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
  }

  [ComImport, Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMNotificationClient {
    void OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId, int dwNewState);
    void OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId);
    void OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId);
    void OnDefaultDeviceChanged(EDataFlow flow, ERole role, [MarshalAs(UnmanagedType.LPWStr)] string pwstrDefaultDeviceId);
    void OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId, PROPERTYKEY key);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    int OpenPropertyStore(int stgmAccess, out IPropertyStore ppProperties);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    int GetState(out int pdwState);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceCollection {
    int GetCount(out int pcDevices);
    int Item(int nDevice, out IMMDevice ppDevice);
  }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(EDataFlow dataFlow, int dwStateMask, out IMMDeviceCollection ppDevices);
    int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice ppEndpoint);
    int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
    int RegisterEndpointNotificationCallback(IMMNotificationClient pClient);
    int UnregisterEndpointNotificationCallback(IMMNotificationClient pClient);
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  public class MMDeviceEnumeratorCom {}

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out int pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
  }

  [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface ISimpleAudioVolume {
    int SetMasterVolume(float fLevel, ref Guid EventContext);
    int GetMasterVolume(out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid EventContext);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
  }

  [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionControl {
    int GetState(out AudioSessionState pRetVal);
    int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    int GetGroupingParam(out Guid pRetVal);
    int SetGroupingParam(ref Guid Override, ref Guid EventContext);
    int RegisterAudioSessionNotification(IntPtr NewNotifications);
    int UnregisterAudioSessionNotification(IntPtr NewNotifications);
  }

  [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionControl2 {
    int GetState(out AudioSessionState pRetVal);
    int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string Value, ref Guid EventContext);
    int GetGroupingParam(out Guid pRetVal);
    int SetGroupingParam(ref Guid Override, ref Guid EventContext);
    int RegisterAudioSessionNotification(IntPtr NewNotifications);
    int UnregisterAudioSessionNotification(IntPtr NewNotifications);
    int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string pRetVal);
    int GetProcessId(out uint pRetVal);
    int IsSystemSoundsSession();
    int SetDuckingPreference(bool optOut);
  }

  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionEnumerator {
    int GetCount(out int SessionCount);
    int GetSession(int SessionCount, out IAudioSessionControl Session);
  }

  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioSessionManager2 {
    int GetAudioSessionControl(IntPtr AudioSessionGuid, uint StreamFlags, out IAudioSessionControl SessionControl);
    int GetSimpleAudioVolume(IntPtr AudioSessionGuid, uint StreamFlags, out ISimpleAudioVolume AudioVolume);
    int GetSessionEnumerator(out IAudioSessionEnumerator SessionEnum);
  }

  [ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPolicyConfig {
    int GetMixFormat(string pszDeviceName, IntPtr ppFormat);
    int GetDeviceFormat(string pszDeviceName, bool bDefault, IntPtr ppFormat);
    int ResetDeviceFormat(string pszDeviceName);
    int SetDeviceFormat(string pszDeviceName, IntPtr pEndpointFormat, IntPtr mixFormat);
    int GetProcessingPeriod(string pszDeviceName, bool bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
    int SetProcessingPeriod(string pszDeviceName, IntPtr pmftPeriod);
    int GetShareMode(string pszDeviceName, IntPtr pMode);
    int SetShareMode(string pszDeviceName, IntPtr mode);
    int GetPropertyValue(string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
    int SetPropertyValue(string pszDeviceName, bool bFxStore, IntPtr key, IntPtr pv);
    int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, ERole role);
    int SetEndpointVisibility([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, [MarshalAs(UnmanagedType.Bool)] bool bVisible);
  }

  [ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")]
  public class PolicyConfigClientCom {}

  public class DeviceWatcher : IMMNotificationClient {
    public volatile int Dirty = 0;
    public void OnDeviceStateChanged(string id, int state) { Dirty = 1; }
    public void OnDeviceAdded(string id) { Dirty = 1; }
    public void OnDeviceRemoved(string id) { Dirty = 1; }
    public void OnDefaultDeviceChanged(EDataFlow flow, ERole role, string id) { Dirty = 1; }
    public void OnPropertyValueChanged(string id, PROPERTYKEY key) { Dirty = 1; }
  }

  public static class CoreAudioBridge {
    private static readonly Guid IID_IAudioEndpointVolume = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
    private static readonly Guid IID_IAudioSessionManager2 = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
    private static PROPERTYKEY PKEY_Device_FriendlyName = new PROPERTYKEY {
      fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"),
      pid = 14
    };
    private static readonly object _sync = new object();
    private static IMMDeviceEnumerator _enumerator;
    private static DeviceWatcher _watcher;
    private static IPolicyConfig _policyConfig;
    private static bool _policyChecked = false;

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    private static IMMDeviceEnumerator Enumerator() {
      if (_enumerator == null) {
        _enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
        try {
          _watcher = new DeviceWatcher();
          _enumerator.RegisterEndpointNotificationCallback(_watcher);
        } catch { }
      }
      return _enumerator;
    }

    private static IPolicyConfig PolicyConfig() {
      if (!_policyChecked) {
        _policyChecked = true;
        try {
          _policyConfig = (IPolicyConfig)(new PolicyConfigClientCom());
        } catch {
          _policyConfig = null;
        }
      }
      return _policyConfig;
    }

    public static bool ConsumeDirty() {
      if (_watcher == null) return false;
      return Interlocked.Exchange(ref _watcher.Dirty, 0) == 1;
    }

    private static string GetFriendlyName(IMMDevice device) {
      IPropertyStore store = null;
      try {
        if (device.OpenPropertyStore(0, out store) != 0 || store == null) return "Audio Device";
        PROPVARIANT pv;
        if (store.GetValue(ref PKEY_Device_FriendlyName, out pv) == 0) {
          try {
            if (pv.vt == 31 && pv.ptr != IntPtr.Zero) {
              return Marshal.PtrToStringUni(pv.ptr) ?? "Audio Device";
            }
          } finally {
            PropVariantClear(ref pv);
          }
        }
      } catch {
      } finally {
        if (store != null) Marshal.ReleaseComObject(store);
      }
      return "Audio Device";
    }

    private static string GetDefaultId(EDataFlow flow) {
      IMMDevice dev = null;
      try {
        if (Enumerator().GetDefaultAudioEndpoint(flow, ERole.eMultimedia, out dev) == 0 && dev != null) {
          string id;
          if (dev.GetId(out id) == 0) return id;
        }
      } catch {
      } finally {
        if (dev != null) Marshal.ReleaseComObject(dev);
      }
      return null;
    }

    private static List<Dictionary<string, object>> EnumerateFlow(EDataFlow flow, string defaultId) {
      var list = new List<Dictionary<string, object>>();
      IMMDeviceCollection col = null;
      try {
        if (Enumerator().EnumAudioEndpoints(flow, 1, out col) != 0 || col == null) return list;
        int count = 0;
        col.GetCount(out count);
        for (int i = 0; i < count; i++) {
          IMMDevice dev = null;
          try {
            col.Item(i, out dev);
            if (dev == null) continue;
            string id = null;
            dev.GetId(out id);
            if (string.IsNullOrEmpty(id)) continue;
            int st = 1;
            dev.GetState(out st);
            list.Add(new Dictionary<string, object> {
              { "id", id },
              { "name", GetFriendlyName(dev) },
              { "flow", flow == EDataFlow.eRender ? "render" : "capture" },
              { "isDefault", id == defaultId },
              { "state", st == 1 ? "active" : (st == 2 ? "disabled" : (st == 8 ? "unplugged" : "unknown")) }
            });
          } finally {
            if (dev != null) Marshal.ReleaseComObject(dev);
          }
        }
      } finally {
        if (col != null) Marshal.ReleaseComObject(col);
      }
      return list;
    }

    private static string CleanDisplayName(string rawName, uint pid, bool isSystemSounds) {
      if (isSystemSounds) return "System Sounds";
      string name = string.IsNullOrWhiteSpace(rawName) ? "" : rawName.Trim();
      if (name.StartsWith("@")) name = "";
      if (!string.IsNullOrEmpty(name)) return name;
      if (pid > 0) {
        try {
          using (var proc = Process.GetProcessById((int)pid)) {
            if (!string.IsNullOrWhiteSpace(proc.ProcessName)) return proc.ProcessName;
          }
        } catch { }
        return "PID " + pid;
      }
      return "Audio Session";
    }

    public static Dictionary<string, object> GetSnapshot() {
      lock (_sync) {
        string defaultRenderId = GetDefaultId(EDataFlow.eRender);
        string defaultCaptureId = GetDefaultId(EDataFlow.eCapture);
        var playbackDevices = EnumerateFlow(EDataFlow.eRender, defaultRenderId);
        var recordingDevices = EnumerateFlow(EDataFlow.eCapture, defaultCaptureId);

        Dictionary<string, object> master = null;
        var sessions = new List<Dictionary<string, object>>();
        bool hasMasterVol = false;
        bool hasMasterMute = false;
        bool hasSessions = false;

        IMMDevice defaultDev = null;
        try {
          if (Enumerator().GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out defaultDev) == 0 && defaultDev != null) {
            string devName = GetFriendlyName(defaultDev);
            int? volPct = null;
            bool? muted = null;

            object volObj = null;
            try {
              Guid iidVol = IID_IAudioEndpointVolume;
              if (defaultDev.Activate(ref iidVol, 23, IntPtr.Zero, out volObj) == 0 && volObj != null) {
                var epVol = (IAudioEndpointVolume)volObj;
                float scalar = 0f;
                if (epVol.GetMasterVolumeLevelScalar(out scalar) == 0) {
                  volPct = (int)Math.Round(Math.Max(0f, Math.Min(1f, scalar)) * 100f);
                  hasMasterVol = true;
                }
                bool isMuted = false;
                if (epVol.GetMute(out isMuted) == 0) {
                  muted = isMuted;
                  hasMasterMute = true;
                }
              }
            } catch {
            } finally {
              if (volObj != null) Marshal.ReleaseComObject(volObj);
            }

            master = new Dictionary<string, object> {
              { "deviceId", defaultRenderId },
              { "deviceName", devName },
              { "volumePct", volPct },
              { "muted", muted }
            };

            object mgrObj = null;
            IAudioSessionEnumerator sessionEnum = null;
            try {
              Guid iidMgr = IID_IAudioSessionManager2;
              if (defaultDev.Activate(ref iidMgr, 23, IntPtr.Zero, out mgrObj) == 0 && mgrObj != null) {
                var mgr = (IAudioSessionManager2)mgrObj;
                if (mgr.GetSessionEnumerator(out sessionEnum) == 0 && sessionEnum != null) {
                  hasSessions = true;
                  int scount = 0;
                  sessionEnum.GetCount(out scount);
                  for (int i = 0; i < scount; i++) {
                    IAudioSessionControl ctrl = null;
                    try {
                      sessionEnum.GetSession(i, out ctrl);
                      if (ctrl == null) continue;
                      AudioSessionState sstate = AudioSessionState.Inactive;
                      ctrl.GetState(out sstate);
                      if (sstate == AudioSessionState.Expired) continue;

                      string dname = "";
                      ctrl.GetDisplayName(out dname);
                      var ctrl2 = ctrl as IAudioSessionControl2;
                      uint pid = 0;
                      string instId = null;
                      bool isSys = false;
                      if (ctrl2 != null) {
                        ctrl2.GetProcessId(out pid);
                        ctrl2.GetSessionInstanceIdentifier(out instId);
                        isSys = ctrl2.IsSystemSoundsSession() == 0;
                      }
                      if (string.IsNullOrEmpty(instId)) {
                        instId = "session-" + i + "-" + pid;
                      }

                      int? sVol = null;
                      bool? sMute = null;
                      var simple = ctrl as ISimpleAudioVolume;
                      if (simple != null) {
                        float sv = 0f;
                        if (simple.GetMasterVolume(out sv) == 0) {
                          sVol = (int)Math.Round(Math.Max(0f, Math.Min(1f, sv)) * 100f);
                        }
                        bool sm = false;
                        if (simple.GetMute(out sm) == 0) {
                          sMute = sm;
                        }
                      }

                      string resolvedName = CleanDisplayName(dname, pid, isSys);
                      sessions.Add(new Dictionary<string, object> {
                        { "id", instId },
                        { "pid", (int)pid },
                        { "name", resolvedName },
                        { "displayName", resolvedName },
                        { "volumePct", sVol },
                        { "muted", sMute },
                        { "state", sstate == AudioSessionState.Active ? "active" : "inactive" }
                      });
                    } catch {
                    } finally {
                      if (ctrl != null) Marshal.ReleaseComObject(ctrl);
                    }
                  }
                }
              }
            } catch {
            } finally {
              if (sessionEnum != null) Marshal.ReleaseComObject(sessionEnum);
              if (mgrObj != null) Marshal.ReleaseComObject(mgrObj);
            }
          }
        } catch {
        } finally {
          if (defaultDev != null) Marshal.ReleaseComObject(defaultDev);
        }

        bool canSwitchDefault = PolicyConfig() != null;
        return new Dictionary<string, object> {
          { "supported", true },
          { "platform", "win32" },
          { "backend", "windows-core-audio" },
          { "updatedAt", DateTime.UtcNow.ToString("o") },
          { "playbackDevices", playbackDevices },
          { "recordingDevices", recordingDevices },
          { "master", master },
          { "sessions", sessions },
          { "capabilities", new Dictionary<string, object> {
            { "enumerateDevices", true },
            { "masterVolume", hasMasterVol },
            { "masterMute", hasMasterMute },
            { "setDefaultPlayback", canSwitchDefault },
            { "setDefaultRecording", canSwitchDefault },
            { "perAppSessions", hasSessions }
          }}
        };
      }
    }

    public static void SetMasterVolume(int volumePct) {
      lock (_sync) {
        IMMDevice dev = null;
        object volObj = null;
        try {
          if (Enumerator().GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out dev) != 0 || dev == null) {
            throw new InvalidOperationException("No active default playback device.");
          }
          Guid iidVol = IID_IAudioEndpointVolume;
          if (dev.Activate(ref iidVol, 23, IntPtr.Zero, out volObj) != 0 || volObj == null) {
            throw new InvalidOperationException("Master volume interface unavailable.");
          }
          Guid ctx = Guid.Empty;
          float scalar = Math.Max(0f, Math.Min(1f, volumePct / 100f));
          ((IAudioEndpointVolume)volObj).SetMasterVolumeLevelScalar(scalar, ref ctx);
        } finally {
          if (volObj != null) Marshal.ReleaseComObject(volObj);
          if (dev != null) Marshal.ReleaseComObject(dev);
        }
      }
    }

    public static void SetMasterMute(bool muted) {
      lock (_sync) {
        IMMDevice dev = null;
        object volObj = null;
        try {
          if (Enumerator().GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out dev) != 0 || dev == null) {
            throw new InvalidOperationException("No active default playback device.");
          }
          Guid iidVol = IID_IAudioEndpointVolume;
          if (dev.Activate(ref iidVol, 23, IntPtr.Zero, out volObj) != 0 || volObj == null) {
            throw new InvalidOperationException("Master mute interface unavailable.");
          }
          Guid ctx = Guid.Empty;
          ((IAudioEndpointVolume)volObj).SetMute(muted, ref ctx);
        } finally {
          if (volObj != null) Marshal.ReleaseComObject(volObj);
          if (dev != null) Marshal.ReleaseComObject(dev);
        }
      }
    }

    public static void SetDefaultDevice(string flow, string deviceId) {
      lock (_sync) {
        var policy = PolicyConfig();
        if (policy == null) {
          throw new NotSupportedException("Switching default audio device is unavailable on this Windows host.");
        }
        policy.SetDefaultEndpoint(deviceId, ERole.eConsole);
        policy.SetDefaultEndpoint(deviceId, ERole.eMultimedia);
        policy.SetDefaultEndpoint(deviceId, ERole.eCommunications);
      }
    }

    public static void SetSessionVolumeOrMute(string sessionId, int? volumePct, bool? muted) {
      lock (_sync) {
        IMMDevice dev = null;
        object mgrObj = null;
        IAudioSessionEnumerator sessionEnum = null;
        try {
          if (Enumerator().GetDefaultAudioEndpoint(EDataFlow.eRender, ERole.eMultimedia, out dev) != 0 || dev == null) {
            throw new InvalidOperationException("No active default playback device.");
          }
          Guid iidMgr = IID_IAudioSessionManager2;
          if (dev.Activate(ref iidMgr, 23, IntPtr.Zero, out mgrObj) != 0 || mgrObj == null) {
            throw new InvalidOperationException("Session manager unavailable.");
          }
          var mgr = (IAudioSessionManager2)mgrObj;
          mgr.GetSessionEnumerator(out sessionEnum);
          if (sessionEnum == null) throw new InvalidOperationException("Session enumerator unavailable.");
          int count = 0;
          sessionEnum.GetCount(out count);
          bool matched = false;
          for (int i = 0; i < count; i++) {
            IAudioSessionControl ctrl = null;
            try {
              sessionEnum.GetSession(i, out ctrl);
              if (ctrl == null) continue;
              var ctrl2 = ctrl as IAudioSessionControl2;
              uint pid = 0;
              string instId = null;
              if (ctrl2 != null) {
                ctrl2.GetProcessId(out pid);
                ctrl2.GetSessionInstanceIdentifier(out instId);
              }
              if (string.IsNullOrEmpty(instId)) instId = "session-" + i + "-" + pid;
              if (instId != sessionId) continue;

              var simple = ctrl as ISimpleAudioVolume;
              if (simple == null) throw new NotSupportedException("Session does not support volume control.");
              Guid ctx = Guid.Empty;
              if (volumePct.HasValue) {
                float scalar = Math.Max(0f, Math.Min(1f, volumePct.Value / 100f));
                simple.SetMasterVolume(scalar, ref ctx);
              }
              if (muted.HasValue) {
                simple.SetMute(muted.Value, ref ctx);
              }
              matched = true;
              break;
            } finally {
              if (ctrl != null) Marshal.ReleaseComObject(ctrl);
            }
          }
          if (!matched) {
            throw new InvalidOperationException("Audio session not found or no longer active.");
          }
        } finally {
          if (sessionEnum != null) Marshal.ReleaseComObject(sessionEnum);
          if (mgrObj != null) Marshal.ReleaseComObject(mgrObj);
          if (dev != null) Marshal.ReleaseComObject(dev);
        }
      }
    }
  }
}
'@

Add-Type -TypeDefinition $csSource -Language CSharp

$readerTask = [Console]::In.ReadLineAsync()
$lastEmitAt = [DateTime]::UtcNow
$lastJson = ''

function Emit-Line($obj) {
  $json = ($obj | ConvertTo-Json -Depth 8 -Compress)
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

$initialSnapshot = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
$lastJson = ($initialSnapshot | ConvertTo-Json -Depth 8 -Compress)
Emit-Line @{ type = 'ready'; snapshot = $initialSnapshot }

while ($true) {
  if ($readerTask.Wait(350)) {
    $line = $readerTask.Result
    if ($null -eq $line) { break }
    $readerTask = [Console]::In.ReadLineAsync()
    if ([string]::IsNullOrWhiteSpace($line)) { continue }

    $reqId = ''
    try {
      $cmd = $line | ConvertFrom-Json
      $reqId = [string]$cmd.id
      $action = [string]$cmd.action
      switch ($action) {
        'snapshot' {
          $snap = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
          Emit-Line @{ type = 'response'; id = $reqId; ok = $true; snapshot = $snap }
        }
        'setMasterVolume' {
          [JarvisNativeAudio.CoreAudioBridge]::SetMasterVolume([int]$cmd.volumePct)
          $snap = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
          Emit-Line @{ type = 'response'; id = $reqId; ok = $true; snapshot = $snap }
        }
        'setMasterMute' {
          [JarvisNativeAudio.CoreAudioBridge]::SetMasterMute([bool]$cmd.muted)
          $snap = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
          Emit-Line @{ type = 'response'; id = $reqId; ok = $true; snapshot = $snap }
        }
        'setDefaultDevice' {
          [JarvisNativeAudio.CoreAudioBridge]::SetDefaultDevice([string]$cmd.flow, [string]$cmd.deviceId)
          $snap = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
          Emit-Line @{ type = 'response'; id = $reqId; ok = $true; snapshot = $snap }
        }
        'setSessionVolume' {
          [JarvisNativeAudio.CoreAudioBridge]::SetSessionVolumeOrMute([string]$cmd.sessionId, [int]$cmd.volumePct, $null)
          $snap = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
          Emit-Line @{ type = 'response'; id = $reqId; ok = $true; snapshot = $snap }
        }
        'setSessionMute' {
          [JarvisNativeAudio.CoreAudioBridge]::SetSessionVolumeOrMute([string]$cmd.sessionId, $null, [bool]$cmd.muted)
          $snap = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
          Emit-Line @{ type = 'response'; id = $reqId; ok = $true; snapshot = $snap }
        }
        default {
          Emit-Line @{ type = 'response'; id = $reqId; ok = $false; error = ('Unsupported audio action: ' + $action) }
        }
      }
    } catch {
      Emit-Line @{ type = 'response'; id = $reqId; ok = $false; error = $_.Exception.Message }
    }
    continue
  }

  $dirty = [JarvisNativeAudio.CoreAudioBridge]::ConsumeDirty()
  $elapsedMs = ([DateTime]::UtcNow - $lastEmitAt).TotalMilliseconds
  if ($dirty -or $elapsedMs -ge 1800) {
    try {
      $snap = [JarvisNativeAudio.CoreAudioBridge]::GetSnapshot()
      $snapCompare = @{
        playbackDevices = $snap.playbackDevices
        recordingDevices = $snap.recordingDevices
        master = $snap.master
        sessions = $snap.sessions
        capabilities = $snap.capabilities
      } | ConvertTo-Json -Depth 8 -Compress
      if ($snapCompare -ne $lastJson) {
        $lastJson = $snapCompare
        Emit-Line @{ type = 'event'; event = 'changed'; snapshot = $snap }
      }
      $lastEmitAt = [DateTime]::UtcNow
    } catch { }
  }
}
`;

function parsePactlBlocks(text) {
  const blocks = [];
  let current = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const header = /^(Sink|Source|Sink Input)\s+#(\d+)/i.exec(line);
    if (header) {
      if (current) blocks.push(current);
      current = { kind: header[1].toLowerCase(), index: header[2], props: {} };
      continue;
    }
    if (!current) continue;
    const kv = /^\s+(Name|Description|State|Mute|Volume|application\.name|media\.name)\s*[:=]\s*(.+)$/.exec(line);
    if (kv) {
      current.props[kv[1]] = kv[2].trim();
    } else {
      const propKv = /^\s+application\.name\s*=\s*"([^"]+)"/.exec(line);
      if (propKv) current.props['application.name'] = propKv[1];
      const pidKv = /^\s+application\.process\.id\s*=\s*"(\d+)"/.exec(line);
      if (pidKv) current.props.pid = Number(pidKv[1]);
    }
  }
  if (current) blocks.push(current);
  return blocks;
}

function parsePactlVolumePct(volumeLine) {
  const match = /(\d+)%/.exec(String(volumeLine || ''));
  if (!match) return null;
  const pct = Number(match[1]);
  return Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : null;
}

class AudioMixerManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.platform = options.platform || process.platform;
    this.spawnFn = options.spawnFn || spawn;
    this.execFileFn = options.execFileFn || execFile;
    this.pollIntervalMs = typeof options.pollIntervalMs === 'number' ? options.pollIntervalMs : 2500;
    this.commandTimeoutMs = typeof options.commandTimeoutMs === 'number' ? options.commandTimeoutMs : 5000;

    this.worker = null;
    this.workerStdoutBuffer = '';
    this.pendingRequests = new Map();
    this.lastSnapshot = null;
    this.lastFingerprint = '';
    this.pollTimer = null;
    this.disposed = false;
    this.workerStartPromise = null;
  }

  runExecFile(file, args, timeout = 3000) {
    return new Promise((resolve, reject) => {
      this.execFileFn(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
          return;
        }
        resolve(String(stdout || ''));
      });
    });
  }

  emitSnapshotIfChanged(snapshot) {
    this.lastSnapshot = snapshot;
    const fp = buildSnapshotFingerprint(snapshot);
    if (fp !== this.lastFingerprint) {
      this.lastFingerprint = fp;
      this.emit('changed', snapshot);
    }
  }

  async ensureWindowsWorker() {
    if (this.disposed) {
      throw new Error('Audio mixer is disposed.');
    }
    if (this.worker && !this.worker.killed && this.worker.exitCode === null) {
      return this.worker;
    }
    if (this.workerStartPromise) {
      return this.workerStartPromise;
    }

    this.workerStartPromise = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out initializing Windows Core Audio worker.'));
        }
      }, this.commandTimeoutMs + 3000);

      let child;
      try {
        child = this.spawnFn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
          {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          }
        );
      } catch (err) {
        clearTimeout(timer);
        reject(err);
        return;
      }

      this.worker = child;
      this.workerStdoutBuffer = '';

      const failAllPending = (reason) => {
        for (const [reqId, pending] of this.pendingRequests.entries()) {
          clearTimeout(pending.timer);
          pending.reject(new Error(reason));
          this.pendingRequests.delete(reqId);
        }
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        this.workerStdoutBuffer += chunk;
        const lines = this.workerStdoutBuffer.split(/\r?\n/);
        this.workerStdoutBuffer = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.type === 'ready') {
            clearTimeout(timer);
            if (msg.snapshot) {
              this.emitSnapshotIfChanged(normalizeSnapshot(msg.snapshot, 'win32'));
            }
            if (!settled) {
              settled = true;
              resolve(child);
            }
            continue;
          }
          if (msg.type === 'event' && msg.event === 'changed' && msg.snapshot) {
            this.emitSnapshotIfChanged(normalizeSnapshot(msg.snapshot, 'win32'));
            continue;
          }
          if (msg.type === 'response' && typeof msg.id === 'string') {
            const pending = this.pendingRequests.get(msg.id);
            if (pending) {
              clearTimeout(pending.timer);
              this.pendingRequests.delete(msg.id);
              pending.resolve(msg);
            }
          }
        }
      });

      let stderrTail = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk).slice(-1000);
      });

      child.once('error', (err) => {
        clearTimeout(timer);
        if (this.worker === child) this.worker = null;
        failAllPending(err.message);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      child.once('exit', (code) => {
        clearTimeout(timer);
        if (this.worker === child) this.worker = null;
        const reason = stderrTail.trim() || `Windows audio worker exited with code ${code}`;
        failAllPending(reason);
        if (!settled) {
          settled = true;
          reject(new Error(reason));
        }
      });

      child.stdin.write(`${WINDOWS_CORE_AUDIO_PS_SCRIPT}\n`);
    }).finally(() => {
      this.workerStartPromise = null;
    });

    return this.workerStartPromise;
  }

  async sendWindowsCommand(action, payload = {}) {
    const child = await this.ensureWindowsWorker();
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Audio command "${action}" timed out.`));
      }, this.commandTimeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, action, ...payload })}\n`);
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        reject(err);
      }
    });
  }

  async readLinuxPulseSnapshot() {
    const defaultSink = (await this.runExecFile('pactl', ['get-default-sink'])).trim();
    const defaultSource = (await this.runExecFile('pactl', ['get-default-source'])).trim();
    const sinksRaw = await this.runExecFile('pactl', ['list', 'sinks']);
    const sourcesRaw = await this.runExecFile('pactl', ['list', 'sources']);
    const sinkInputsRaw = await this.runExecFile('pactl', ['list', 'sink-inputs']);

    const sinkBlocks = parsePactlBlocks(sinksRaw);
    const playbackDevices = sinkBlocks
      .filter((b) => b.props.Name)
      .map((b) => ({
        id: b.props.Name,
        name: b.props.Description || b.props.Name,
        flow: 'render',
        isDefault: b.props.Name === defaultSink,
        state: b.props.State === 'RUNNING' || b.props.State === 'IDLE' ? 'active' : 'unknown',
      }));

    const sourceBlocks = parsePactlBlocks(sourcesRaw);
    const physicalSources = sourceBlocks.filter((b) => b.props.Name && !b.props.Name.endsWith('.monitor'));
    const chosenSources = physicalSources.length > 0 ? physicalSources : sourceBlocks.filter((b) => b.props.Name);
    const recordingDevices = chosenSources.map((b) => ({
      id: b.props.Name,
      name: b.props.Description || b.props.Name,
      flow: 'capture',
      isDefault: b.props.Name === defaultSource,
      state: b.props.State === 'RUNNING' || b.props.State === 'IDLE' ? 'active' : 'unknown',
    }));

    const activeSinkBlock = sinkBlocks.find((b) => b.props.Name === defaultSink) || sinkBlocks[0] || null;
    const master = activeSinkBlock
      ? {
          deviceId: activeSinkBlock.props.Name || defaultSink || null,
          deviceName: activeSinkBlock.props.Description || activeSinkBlock.props.Name || null,
          volumePct: parsePactlVolumePct(activeSinkBlock.props.Volume),
          muted: activeSinkBlock.props.Mute === 'yes',
        }
      : null;

    const sessionBlocks = parsePactlBlocks(sinkInputsRaw);
    const sessions = sessionBlocks.map((b) => {
      const appName = b.props['application.name'] || `Audio Stream #${b.index}`;
      return {
        id: String(b.index),
        pid: typeof b.props.pid === 'number' ? b.props.pid : 0,
        name: appName,
        displayName: b.props['media.name'] ? `${appName} — ${b.props['media.name']}` : appName,
        volumePct: parsePactlVolumePct(b.props.Volume),
        muted: b.props.Mute === 'yes',
        state: 'active',
      };
    });

    return normalizeSnapshot(
      {
        supported: true,
        platform: 'linux',
        backend: 'linux-pulse',
        updatedAt: new Date().toISOString(),
        playbackDevices,
        recordingDevices,
        master,
        sessions,
        capabilities: {
          enumerateDevices: true,
          masterVolume: Boolean(master),
          masterMute: Boolean(master),
          setDefaultPlayback: playbackDevices.length > 0,
          setDefaultRecording: recordingDevices.length > 0,
          perAppSessions: true,
        },
      },
      'linux'
    );
  }

  async getSnapshot() {
    if (this.disposed) {
      return createUnsupportedSnapshot(this.platform, 'Audio mixer shut down.');
    }

    if (this.platform === 'win32') {
      try {
        const response = await this.sendWindowsCommand('snapshot');
        if (!response.ok || !response.snapshot) {
          return createUnsupportedSnapshot(
            'win32',
            response.error || 'Failed to read Windows Core Audio state.'
          );
        }
        const normalized = normalizeSnapshot(response.snapshot, 'win32');
        this.emitSnapshotIfChanged(normalized);
        return normalized;
      } catch (err) {
        return createUnsupportedSnapshot(
          'win32',
          err instanceof Error ? err.message : 'Windows Core Audio unavailable.'
        );
      }
    }

    if (this.platform === 'linux') {
      try {
        const snapshot = await this.readLinuxPulseSnapshot();
        this.emitSnapshotIfChanged(snapshot);
        return snapshot;
      } catch {
        const unsupported = createUnsupportedSnapshot(
          'linux',
          'Native system audio control requires a running PulseAudio or PipeWire session.'
        );
        this.emitSnapshotIfChanged(unsupported);
        return unsupported;
      }
    }

    const unsupported = createUnsupportedSnapshot(
      this.platform,
      `Native system audio mixer is not supported on platform "${this.platform}".`
    );
    this.emitSnapshotIfChanged(unsupported);
    return unsupported;
  }

  async setMasterVolume(rawVolumePct) {
    const valid = validateVolumePct(rawVolumePct);
    if (!valid.valid) return { ok: false, error: valid.error };

    if (this.platform === 'win32') {
      try {
        const res = await this.sendWindowsCommand('setMasterVolume', { volumePct: valid.value });
        if (!res.ok) return { ok: false, error: res.error || 'Failed to set master volume.' };
        const snapshot = normalizeSnapshot(res.snapshot, 'win32');
        this.emitSnapshotIfChanged(snapshot);
        return { ok: true, snapshot };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set master volume.' };
      }
    }

    if (this.platform === 'linux') {
      try {
        await this.runExecFile('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${valid.value}%`]);
        const snapshot = await this.getSnapshot();
        return { ok: snapshot.supported, snapshot, ...(snapshot.supported ? {} : { error: snapshot.reason }) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set master volume.' };
      }
    }

    return { ok: false, error: `Master volume control is unsupported on ${this.platform}.` };
  }

  async setMasterMute(rawMuted) {
    const valid = validateBooleanFlag(rawMuted, 'Muted');
    if (!valid.valid) return { ok: false, error: valid.error };

    if (this.platform === 'win32') {
      try {
        const res = await this.sendWindowsCommand('setMasterMute', { muted: valid.value });
        if (!res.ok) return { ok: false, error: res.error || 'Failed to set master mute.' };
        const snapshot = normalizeSnapshot(res.snapshot, 'win32');
        this.emitSnapshotIfChanged(snapshot);
        return { ok: true, snapshot };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set master mute.' };
      }
    }

    if (this.platform === 'linux') {
      try {
        await this.runExecFile('pactl', ['set-sink-mute', '@DEFAULT_SINK@', valid.value ? '1' : '0']);
        const snapshot = await this.getSnapshot();
        return { ok: snapshot.supported, snapshot, ...(snapshot.supported ? {} : { error: snapshot.reason }) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set master mute.' };
      }
    }

    return { ok: false, error: `Master mute control is unsupported on ${this.platform}.` };
  }

  async setDefaultDevice(rawFlow, rawDeviceId) {
    const validFlow = validateAudioFlow(rawFlow);
    if (!validFlow.valid) return { ok: false, error: validFlow.error };
    const validId = validateAudioDeviceId(rawDeviceId);
    if (!validId.valid) return { ok: false, error: validId.error };

    if (this.platform === 'win32') {
      try {
        const res = await this.sendWindowsCommand('setDefaultDevice', {
          flow: validFlow.value,
          deviceId: validId.value,
        });
        if (!res.ok) return { ok: false, error: res.error || 'Failed to switch default audio device.' };
        const snapshot = normalizeSnapshot(res.snapshot, 'win32');
        this.emitSnapshotIfChanged(snapshot);
        return { ok: true, snapshot };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to switch default audio device.' };
      }
    }

    if (this.platform === 'linux') {
      try {
        const cmd = validFlow.value === 'render' ? 'set-default-sink' : 'set-default-source';
        await this.runExecFile('pactl', [cmd, validId.value]);
        const snapshot = await this.getSnapshot();
        return { ok: snapshot.supported, snapshot, ...(snapshot.supported ? {} : { error: snapshot.reason }) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to switch default audio device.' };
      }
    }

    return { ok: false, error: `Default device switching is unsupported on ${this.platform}.` };
  }

  async setSessionVolume(rawSessionId, rawVolumePct) {
    const validSession = validateAudioSessionId(rawSessionId);
    if (!validSession.valid) return { ok: false, error: validSession.error };
    const validVol = validateVolumePct(rawVolumePct);
    if (!validVol.valid) return { ok: false, error: validVol.error };

    if (this.platform === 'win32') {
      try {
        const res = await this.sendWindowsCommand('setSessionVolume', {
          sessionId: validSession.value,
          volumePct: validVol.value,
        });
        if (!res.ok) return { ok: false, error: res.error || 'Failed to set session volume.' };
        const snapshot = normalizeSnapshot(res.snapshot, 'win32');
        this.emitSnapshotIfChanged(snapshot);
        return { ok: true, snapshot };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set session volume.' };
      }
    }

    if (this.platform === 'linux') {
      if (!/^\d+$/.test(validSession.value)) {
        return { ok: false, error: 'Invalid PulseAudio stream index.' };
      }
      try {
        await this.runExecFile('pactl', ['set-sink-input-volume', validSession.value, `${validVol.value}%`]);
        const snapshot = await this.getSnapshot();
        return { ok: snapshot.supported, snapshot, ...(snapshot.supported ? {} : { error: snapshot.reason }) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set session volume.' };
      }
    }

    return { ok: false, error: `Per-app session volume is unsupported on ${this.platform}.` };
  }

  async setSessionMute(rawSessionId, rawMuted) {
    const validSession = validateAudioSessionId(rawSessionId);
    if (!validSession.valid) return { ok: false, error: validSession.error };
    const validMute = validateBooleanFlag(rawMuted, 'Muted');
    if (!validMute.valid) return { ok: false, error: validMute.error };

    if (this.platform === 'win32') {
      try {
        const res = await this.sendWindowsCommand('setSessionMute', {
          sessionId: validSession.value,
          muted: validMute.value,
        });
        if (!res.ok) return { ok: false, error: res.error || 'Failed to set session mute.' };
        const snapshot = normalizeSnapshot(res.snapshot, 'win32');
        this.emitSnapshotIfChanged(snapshot);
        return { ok: true, snapshot };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set session mute.' };
      }
    }

    if (this.platform === 'linux') {
      if (!/^\d+$/.test(validSession.value)) {
        return { ok: false, error: 'Invalid PulseAudio stream index.' };
      }
      try {
        await this.runExecFile('pactl', ['set-sink-input-mute', validSession.value, validMute.value ? '1' : '0']);
        const snapshot = await this.getSnapshot();
        return { ok: snapshot.supported, snapshot, ...(snapshot.supported ? {} : { error: snapshot.reason }) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed to set session mute.' };
      }
    }

    return { ok: false, error: `Per-app session mute is unsupported on ${this.platform}.` };
  }

  startMonitoring() {
    if (this.disposed || this.pollTimer) return;
    if (this.platform === 'win32') {
      void this.ensureWindowsWorker().catch(() => {});
      return;
    }
    if (this.platform === 'linux' && this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        void this.getSnapshot().catch(() => {});
      }, this.pollIntervalMs);
      if (typeof this.pollTimer.unref === 'function') {
        this.pollTimer.unref();
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const [reqId, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Audio mixer disposed.'));
      this.pendingRequests.delete(reqId);
    }
    if (this.worker) {
      try {
        this.worker.stdin?.end();
      } catch {}
      try {
        this.worker.kill();
      } catch {}
      this.worker = null;
    }
    this.removeAllListeners();
  }
}

module.exports = {
  VALID_AUDIO_FLOWS,
  validateAudioFlow,
  validateVolumePct,
  validateBooleanFlag,
  validateAudioDeviceId,
  validateAudioSessionId,
  createEmptyCapabilities,
  createUnsupportedSnapshot,
  normalizeSnapshot,
  AudioMixerManager,
};
