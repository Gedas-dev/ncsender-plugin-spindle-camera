// Builds the block of settings that the flasher writes next to the firmware.
// The camera reads it at start-up (see firmware/main/cam_settings.h for the
// layout). Same scheme as the Vacuum Gauge flasher, without its pin bytes.

function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
  }
  return (~crc) >>> 0;
}

// Returns a problem with the WiFi fields as text, or '' when they can be used.
export function checkSettings(ssid, pass, ip) {
  const enc = new TextEncoder();
  if (!ssid) return pass || ip ? 'Type the WiFi name, or clear the other fields.' : '';
  if (enc.encode(ssid).length > 32) return 'The WiFi name is too long (32 characters at most).';
  if (enc.encode(pass).length > 64) return 'The WiFi password is too long (64 characters at most).';
  if (pass && enc.encode(pass).length < 8) return 'A WiFi password has at least 8 characters.';
  if (ip) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!m || m.slice(1).some((n) => Number(n) > 255)) return 'The fixed address is not valid. Use four numbers, for example 192.168.1.60, or leave it empty.';
  }
  return '';
}

// One flash sector (4096 bytes), unused space filled with 0xFF:
// "CCCFG1\0\0", id, three texts (WiFi name, password, fixed address), checksum.
export function buildCameraBlock(ssid, pass, ip, id) {
  const enc = new TextEncoder();
  const out = new Uint8Array(4096).fill(0xFF);
  out.set([0x43, 0x43, 0x43, 0x46, 0x47, 0x31, 0, 0], 0);            // "CCCFG1\0\0"
  if (id === undefined) id = crypto.getRandomValues(new Uint32Array(1))[0];
  new DataView(out.buffer).setUint32(8, id >>> 0, true);
  let pos = 12;
  for (const text of [ssid, pass, ip || '']) { const t = enc.encode(text); out[pos++] = t.length; out.set(t, pos); pos += t.length; }
  new DataView(out.buffer).setUint32(pos, crc32(out.subarray(0, pos)), true);
  return out;
}

// Which build fits this chip revision (for example 301 = v3.1)? null when none does.
export function variantForRevision(build, revision) {
  return (build.variants || []).find((v) => revision >= v.minRevision && revision <= v.maxRevision) || null;
}
