// Resets 400Wall Gallery to pristine initial production state
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const SPACES_FILE = path.join(DATA_DIR, 'spaces.json');
const HISTORY_FILE = path.join(DATA_DIR, 'ownershipHistory.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');

const W = 52, D = 52;
const slots = [];
const cl = i => (i - 9.5) * 2.4;

[9.4, 7.4, 5.4, 3.4, 1.4].forEach(y => {
  const dy = Math.abs(y - 5.4) * 0.8;
  for (let c = 0; c < 20; c++) {
    const z = cl(c), x = cl(c);
    slots.push({ wall: 'Front wall', x, y, z: -D/2 + 0.1, ry: 0, k: Math.abs(x) * 0.15 + dy });
    slots.push({ wall: 'Left wall', x: -W/2 + 0.05, y, z, ry: Math.PI / 2, k: z + D/2 + dy });
    slots.push({ wall: 'Right wall', x: W/2 - 0.05, y, z, ry: -Math.PI / 2, k: z + D/2 + dy });
    slots.push({ wall: 'Back wall', x, y, z: D/2 - 0.05, ry: Math.PI, k: D + Math.abs(x) * 0.15 + dy });
  }
});

slots.sort((a, b) => a.k - b.k);

const spaces = slots.map((s, i) => {
  const num = i + 1;
  return {
    spaceId: num,
    number: num,
    wall: s.wall,
    x: s.x,
    y: s.y,
    z: s.z,
    ry: s.ry,
    currentOwnerId: null,
    currentOwnerName: null,
    currentImageUrl: null,
    currentPrice: 0,
    lastPurchasedAt: null,
    takeoverCount: 0,
    status: 'available'
  };
});

fs.writeFileSync(SPACES_FILE, JSON.stringify(spaces, null, 2), 'utf8');
fs.writeFileSync(HISTORY_FILE, JSON.stringify([], null, 2), 'utf8');
fs.writeFileSync(USERS_FILE, JSON.stringify([], null, 2), 'utf8');

console.log(`✓ Gallery reset: 400 unclaimed spaces, minimum claim price ₹25, 0 ownership history, and 0 local user profiles.`);
