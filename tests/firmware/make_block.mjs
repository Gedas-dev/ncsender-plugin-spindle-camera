// Test helper: writes a settings block built by the web flasher's own code.
// Usage: node make_block.mjs <out file> <id> <ssid> <pass> <ip>
import { writeFileSync } from 'node:fs';
import { buildCameraBlock } from '../../docs/flasher/settings-block.js';

const [out, id, ssid, pass, ip] = process.argv.slice(2);
writeFileSync(out, buildCameraBlock(ssid, pass, ip, Number(id)));
