const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');
const { applicationDefault, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
let firebaseAdminApp = null;
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || Buffer.byteLength(JWT_SECRET) < 32 || /(placeholder|your[-_ ]|change[-_ ]?me|room400-)/i.test(JWT_SECRET)) {
  throw new Error('Set a unique JWT_SECRET of at least 32 bytes in .env before starting Room400.');
}
const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const SPACES_FILE = path.join(DATA_DIR, 'spaces.json');
const HISTORY_FILE = path.join(DATA_DIR, 'ownershipHistory.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const MIN_STARTING_PRICE = 25;

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Razorpay SDK Setup
let razorpay = null;
const isRazorpayConfigured = process.env.RAZORPAY_KEY_ID && 
  process.env.RAZORPAY_KEY_SECRET && 
  !process.env.RAZORPAY_KEY_ID.includes('placeholder') &&
  !process.env.RAZORPAY_KEY_SECRET.includes('placeholder');
const isSimulationEnabled = process.env.ENABLE_SIMULATED_PAYMENTS === 'true' && process.env.NODE_ENV !== 'production';

if (isRazorpayConfigured) {
  try {
    const Razorpay = require('razorpay');
    razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    });
    console.log('✓ Razorpay initialized with credentials');
  } catch (err) {
    console.warn('! Razorpay setup warning:', err.message);
  }
} else {
  console.log('ℹ Razorpay running in test / simulated mode (configure real keys in .env for production)');
}

// Middleware. The UI and API are served from this same origin, so CORS is not needed.
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Serve only public assets. Never expose the project root, which contains data and server code.
app.use('/uploads', express.static(UPLOADS_DIR));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/firebase-config.js', (req, res) => res.sendFile(path.join(__dirname, 'firebase-config.js')));
app.get('/gallery.html', (req, res) => res.sendFile(path.join(__dirname, 'gallery.html')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const allowedTypes = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp'
    };
    const ext = path.extname(file.originalname).toLowerCase();
    const mime = file.mimetype.toLowerCase();
    if (allowedTypes[ext] === mime) {
      return cb(null, true);
    }
    cb(new Error('Only JPG, JPEG, PNG, and WebP images are supported'));
  }
});

// Firestore is authoritative for gallery state. The in-memory snapshot keeps
// the existing route behavior while every mutation is persisted to Firestore.
const COLLECTIONS = { spaces: 'spaces', users: 'users', history: 'ownershipHistory' };
const dataCache = { spaces: [], users: [], history: [] };
const persistedDocuments = { spaces: new Map(), users: new Map(), history: new Map() };
let firestoreWriteChain = Promise.resolve();

function getAdminApp() {
  if (!firebaseAdminApp) {
    firebaseAdminApp = initializeApp({ credential: applicationDefault(), projectId: process.env.FIREBASE_PROJECT_ID });
  }
  return firebaseAdminApp;
}

function getDb() { return getFirestore(getAdminApp()); }

function collectionForFile(file) {
  if (file === SPACES_FILE) return 'spaces';
  if (file === USERS_FILE) return 'users';
  if (file === HISTORY_FILE) return 'history';
  throw new Error('Unknown data collection');
}

function loadJSON(file, fallback = []) {
  const value = dataCache[collectionForFile(file)];
  return value.length || (collectionForFile(file) === 'spaces' && initialized) ? value : fallback;
}

function documentId(collection, item) {
  if (collection === 'spaces') return String(item.number);
  if (collection === 'users') return String(item.uid);
  return String(item.historyId);
}

function saveJSON(file, data) {
  const collection = collectionForFile(file);
  dataCache[collection] = data;
  const operation = firestoreWriteChain.catch(() => {}).then(async () => {
    const db = getDb();
    const changed = data.filter(item => {
      const id = documentId(collection, item);
      return persistedDocuments[collection].get(id) !== JSON.stringify(item);
    });
    // Batch only changed documents, staying under Firestore's 500-operation limit.
    for (let offset = 0; offset < changed.length; offset += 450) {
      const batch = db.batch();
      for (const item of changed.slice(offset, offset + 450)) {
        const id = documentId(collection, item);
        batch.set(db.collection(COLLECTIONS[collection]).doc(id), item);
      }
      await batch.commit();
    }
    for (const item of changed) persistedDocuments[collection].set(documentId(collection, item), JSON.stringify(item));
  });
  firestoreWriteChain = operation.catch(async err => {
    try {
      dataCache[collection] = await loadFirestoreCollection(collection);
      persistedDocuments[collection].clear();
      for (const item of dataCache[collection]) persistedDocuments[collection].set(documentId(collection, item), JSON.stringify(item));
    } catch (reloadError) {
      console.error('Could not refresh Firestore cache after write failure:', reloadError.message);
    }
    throw err;
  });
  return firestoreWriteChain;
}

let initialized = false;

function publicSpace(space, viewerUid = null) {
  const { currentOwnerId, ...visibleSpace } = space;
  return { ...visibleSpace, isCurrentUserOwner: Boolean(viewerUid && viewerUid === currentOwnerId) };
}

// Canonical geometry is used only when Firestore is completely empty.
function createCanonicalSpaces() {
    console.log('⚡ Generating canonical 400 gallery spaces (100 per wall)...');
    const W = 52, D = 52, H = 11.5;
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

    spaces = slots.map((s, i) => {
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
        description: '',
        currentPrice: 0,
        lastPurchasedAt: null,
        takeoverCount: 0,
        status: 'available'
      };
    });

  return spaces;
}

async function loadFirestoreCollection(key) {
  const snapshot = await getDb().collection(COLLECTIONS[key]).get();
  return snapshot.docs.map(doc => doc.data());
}

async function bootstrapFirestore() {
  const db = getDb();
  const migrationRef = db.collection('system').doc('localJsonMigration');
  const migrationSnapshot = await migrationRef.get();
  if (migrationSnapshot.exists && migrationSnapshot.data().status !== 'complete') {
    throw new Error('A previous Firestore import stopped partway through. Inspect the system/localJsonMigration record before restarting.');
  }
  const [spacesSnapshot, usersSnapshot, historySnapshot] = await Promise.all([
    db.collection(COLLECTIONS.spaces).limit(1).get(),
    db.collection(COLLECTIONS.users).limit(1).get(),
    db.collection(COLLECTIONS.history).limit(1).get()
  ]);
  const firestoreHasAnyData = !spacesSnapshot.empty || !usersSnapshot.empty || !historySnapshot.empty;

  if (!firestoreHasAnyData) {
    if (migrationSnapshot.exists) throw new Error('Firestore collections are empty but a migration record exists. Refusing to re-import automatically.');
    const localSpaces = fs.existsSync(SPACES_FILE) ? JSON.parse(fs.readFileSync(SPACES_FILE, 'utf8')) : createCanonicalSpaces();
    const localUsers = fs.existsSync(USERS_FILE) ? JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')) : [];
    const localHistory = fs.existsSync(HISTORY_FILE) ? JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')) : [];
    if (!Array.isArray(localSpaces) || localSpaces.length !== 400 || !Array.isArray(localUsers) || !Array.isArray(localHistory)) {
      throw new Error('Local JSON data is malformed; refusing Firestore import.');
    }
    const backupDir = path.join(__dirname, `data-backup-before-firestore-${Date.now()}`);
    if (fs.existsSync(DATA_DIR)) fs.cpSync(DATA_DIR, backupDir, { recursive: true, errorOnExist: true });
    await migrationRef.create({ status: 'in-progress', startedAt: new Date().toISOString(), backupDir });
    for (const [key, rows] of [['spaces', localSpaces], ['users', localUsers], ['history', localHistory]]) {
      for (let offset = 0; offset < rows.length; offset += 450) {
        const batch = db.batch();
        for (const item of rows.slice(offset, offset + 450)) {
          const id = documentId(key, item);
          if (!id || id === 'undefined') throw new Error(`Missing document ID in local ${key} data.`);
          batch.create(db.collection(COLLECTIONS[key]).doc(id), item);
        }
        await batch.commit();
      }
    }
    await migrationRef.set({ status: 'complete', completedAt: new Date().toISOString(), backupDir });
    console.log(`✓ Imported local data into Firestore; backup saved at ${backupDir}`);
  } else if (spacesSnapshot.empty) {
    throw new Error('Firestore has existing users/history but no spaces. Refusing to import or overwrite data.');
  }

  [dataCache.spaces, dataCache.users, dataCache.history] = await Promise.all([
    loadFirestoreCollection('spaces'), loadFirestoreCollection('users'), loadFirestoreCollection('history')
  ]);
  for (const key of Object.keys(dataCache)) {
    for (const item of dataCache[key]) persistedDocuments[key].set(documentId(key, item), JSON.stringify(item));
  }
  if (dataCache.spaces.length !== 400) throw new Error(`Expected 400 Firestore spaces; found ${dataCache.spaces.length}.`);
  initialized = true;
  console.log(`✓ Firestore ready: 400 spaces, ${dataCache.users.length} users, ${dataCache.history.length} ownership records.`);
}

// In-Memory Mutex Lock per Space to guarantee Atomic Takeovers & Race-Condition Prevention
const spaceMutexes = new Map();

async function acquireSpaceLock(spaceId) {
  while (spaceMutexes.get(spaceId)) {
    await spaceMutexes.get(spaceId);
  }
  let unlock;
  const promise = new Promise(resolve => { unlock = resolve; });
  spaceMutexes.set(spaceId, promise);
  return () => {
    spaceMutexes.delete(spaceId);
    unlock();
  };
}

// Server-Sent Events (SSE) for Real-time Gallery Sync
const sseClients = new Set();

function broadcastEvent(data) {
  const eventData = data.space ? { ...data, space: publicSpace(data.space) } : data;
  const payload = `data: ${JSON.stringify(eventData)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(`data: ${JSON.stringify({ type: 'CONNECTED', timestamp: Date.now() })}\n\n`);
  sseClients.add(res);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

// Authentication Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], issuer: '400wall', audience: '400wall-api' }, (err, decoded) => {
    if (err) {
      return res.status(403).json({ error: 'Session expired or invalid token. Please sign in again.' });
    }
    req.user = decoded;
    next();
  });
}

// Optional Auth (for visitor inspection)
function optionalAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (token) {
    jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'], issuer: '400wall', audience: '400wall-api' }, (err, decoded) => {
      if (!err) req.user = decoded;
      next();
    });
  } else {
    next();
  }
}

// ==========================================
// AUTHENTICATION ROUTES
// ==========================================

// Exchange a Firebase ID token for the app's existing API session token.
app.post('/api/auth/firebase-session', async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) return res.status(400).json({ error: 'Firebase ID token is required' });

    const identity = await getAuth(getAdminApp()).verifyIdToken(idToken);
    if (!identity.email) return res.status(400).json({ error: 'An email address is required' });

    const users = loadJSON(USERS_FILE, []);
    let user = users.find(u => u.firebaseUid === identity.uid || u.uid === identity.uid);
    if (!user) {
      user = {
        uid: identity.uid,
        firebaseUid: identity.uid,
        email: identity.email.toLowerCase(),
        displayName: identity.name || identity.email.split('@')[0],
        photoURL: identity.picture || '',
        createdAt: new Date().toISOString(),
        totalSpent: 0
      };
      users.push(user);
    } else {
      user.firebaseUid = identity.uid;
      user.email = identity.email.toLowerCase();
      if (identity.name) user.displayName = identity.name;
      if (identity.picture) user.photoURL = identity.picture;
    }
    await saveJSON(USERS_FILE, users);

    const token = jwt.sign(
      { uid: user.uid, email: user.email, displayName: user.displayName, photoURL: user.photoURL },
      JWT_SECRET,
      { expiresIn: '30d', issuer: '400wall', audience: '400wall-api' }
    );
    const safeUser = { ...user };
    delete safeUser.passwordHash;
    res.json({ success: true, token, user: safeUser });
  } catch (err) {
    console.error('Firebase authentication error:', err.stack || err);
    res.status(401).json({
      error: 'Firebase sign-in could not be verified.',
      ...(process.env.NODE_ENV !== 'production' ? { details: err.message } : {})
    });
  }
});

// All account creation and sign-in must go through Firebase Authentication.
app.post('/api/auth/register', (req, res) => res.status(410).json({ error: 'Use Firebase Authentication to create an account.' }));
app.post('/api/auth/login', (req, res) => res.status(410).json({ error: 'Use Firebase Authentication to sign in.' }));
app.post('/api/auth/forgot-password', (req, res) => res.status(410).json({ error: 'Use Firebase Authentication to reset your password.' }));

// Retired: Google identities must be verified by Firebase Authentication.
app.post('/api/auth/google', async (req, res) => {
  res.status(410).json({ error: 'Use Firebase Authentication for Google sign-in.' });
});

// Get Current Authenticated User Profile
app.get('/api/auth/me', authenticateToken, async (req, res) => {
  const users = loadJSON(USERS_FILE, []);
  const user = users.find(u => u.uid === req.user.uid);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const spaces = loadJSON(SPACES_FILE, []);
  const history = loadJSON(HISTORY_FILE, []);

  const ownedSpaces = spaces.filter(s => s.currentOwnerId === user.uid);
  const previouslyOwnedSpaceNumbers = [
    ...new Set(
      history
        .filter(h => h.ownerId === user.uid && spaces.find(s => s.number === h.spaceId)?.currentOwnerId !== user.uid)
        .map(h => h.spaceId)
    )
  ];

  const safeUser = { ...user };
  delete safeUser.passwordHash;

  res.json({
    user: safeUser,
    spacesOwned: ownedSpaces,
    spacesPreviouslyOwned: previouslyOwnedSpaceNumbers
  });
});

// ==========================================
// IMAGE UPLOAD SYSTEM
// ==========================================

const imageUploadWindows = new Map();
function limitImageUploads(req, res, next) {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  let uploadWindow = imageUploadWindows.get(req.user.uid);
  if (!uploadWindow || uploadWindow.resetAt <= now) {
    uploadWindow = { count: 0, resetAt: now + windowMs };
    imageUploadWindows.set(req.user.uid, uploadWindow);
  }
  if (uploadWindow.count >= 30) {
    res.setHeader('Retry-After', Math.ceil((uploadWindow.resetAt - now) / 1000));
    return res.status(429).json({ error: 'Upload limit reached. Please try again later.' });
  }
  uploadWindow.count++;
  if (imageUploadWindows.size > 10000) {
    for (const [uid, entry] of imageUploadWindows) if (entry.resetAt <= now) imageUploadWindows.delete(uid);
  }
  next();
}

function hasValidImageSignature(file) {
  const b = file.buffer;
  if (file.mimetype === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (file.mimetype === 'image/png') return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (file.mimetype === 'image/webp') return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

async function uploadImageKitFile(file) {
  if (!hasValidImageSignature(file)) {
    const error = new Error('The uploaded file is not a valid JPG, PNG, or WebP image.');
    error.statusCode = 400;
    throw error;
  }
  const { IMAGEKIT_PRIVATE_KEY, IMAGEKIT_URL_ENDPOINT } = process.env;
  if (!IMAGEKIT_PRIVATE_KEY || !IMAGEKIT_URL_ENDPOINT) {
    throw new Error('Image storage is not configured. Add ImageKit credentials to .env and restart the server.');
  }

  const form = new FormData();
  const extension = path.extname(file.originalname).toLowerCase() || '.png';
  const filename = `space_${Date.now()}_${uuidv4().slice(0, 8)}${extension}`;
  form.append('file', new Blob([file.buffer], { type: file.mimetype }), filename);
  form.append('fileName', filename);
  form.append('folder', '/400wall');
  form.append('useUniqueFileName', 'true');

  const response = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${IMAGEKIT_PRIVATE_KEY}:`).toString('base64')}` },
    body: form
  });
  const result = await response.json();
  if (!response.ok) {
    console.error('ImageKit upload failed:', result.message || response.statusText);
    throw new Error('ImageKit could not store this image. Check the ImageKit credentials and try again.');
  }
  return result;
}

app.post('/api/upload', authenticateToken, limitImageUploads, upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No image file uploaded' });
  }

  try {
    const result = await uploadImageKitFile(req.file);
    res.json({ success: true, imageUrl: result.url, filename: result.name, size: result.size });
  } catch (err) {
    console.error('ImageKit upload error:', err.message);
    res.status(err.statusCode || 502).json({ error: err.message || 'Could not upload image to ImageKit. Please try again.' });
  }
});

app.put('/api/spaces/:id/image', authenticateToken, limitImageUploads, upload.single('image'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!req.file) return res.status(400).json({ error: 'Choose an image to replace the current artwork.' });

  const releaseLock = await acquireSpaceLock(id);
  try {
    const spaces = loadJSON(SPACES_FILE, []);
    const space = spaces.find(s => s.number === id);
    if (!space) return res.status(404).json({ error: `Space #${id} not found` });
    if (space.currentOwnerId !== req.user.uid) return res.status(403).json({ error: 'Only the current owner can change this artwork.' });

    const result = await uploadImageKitFile(req.file);
    space.currentImageUrl = result.url;
    await saveJSON(SPACES_FILE, spaces);
    broadcastEvent({ type: 'SPACE_UPDATED', space });
    res.json({ success: true, space: publicSpace(space, req.user.uid) });
  } catch (err) {
    console.error('Owner artwork replacement failed:', err.message);
    res.status(err.statusCode || 502).json({ error: err.message || 'Could not replace this artwork.' });
  } finally {
    releaseLock();
  }
});

app.delete('/api/spaces/:id/image', authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const releaseLock = await acquireSpaceLock(id);
  try {
    const spaces = loadJSON(SPACES_FILE, []);
    const space = spaces.find(s => s.number === id);
    if (!space) return res.status(404).json({ error: `Space #${id} not found` });
    if (space.currentOwnerId !== req.user.uid) return res.status(403).json({ error: 'Only the current owner can remove this artwork.' });
    if (!space.currentImageUrl) return res.status(400).json({ error: 'This space has no artwork to remove.' });

    space.currentImageUrl = null;
    await saveJSON(SPACES_FILE, spaces);
    broadcastEvent({ type: 'SPACE_UPDATED', space });
    res.json({ success: true, space: publicSpace(space, req.user.uid) });
  } catch (err) {
    console.error('Owner artwork removal failed:', err.message);
    res.status(500).json({ error: 'Could not remove this artwork. Please try again.' });
  } finally {
    releaseLock();
  }
});

// ==========================================
// GALLERY SPACES ROUTES
// ==========================================

// Get All 400 Spaces
app.get('/api/spaces', optionalAuth, (req, res) => {
  const spaces = loadJSON(SPACES_FILE, []);
  res.json(spaces.map(space => publicSpace(space, req.user?.uid)));
});

// Get Single Space with Full Details and Permanent Ownership History
app.get('/api/spaces/:id', optionalAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const spaces = loadJSON(SPACES_FILE, []);
  const space = spaces.find(s => s.number === id);

  if (!space) {
    return res.status(404).json({ error: `Space #${id} not found` });
  }

  const allHistory = loadJSON(HISTORY_FILE, []);
  // Return history chronologically (newest first or oldest first)
  // Per spec: display previous owners' names, payment amounts, and dates. DO NOT display images.
  const history = allHistory
    .filter(h => h.spaceId === id)
    .sort((a, b) => new Date(b.acquiredAt) - new Date(a.acquiredAt))
    .map(h => ({
      historyId: h.historyId,
      spaceId: h.spaceId,
      ownerName: h.ownerName,
      amountPaid: h.amountPaid,
      acquiredAt: h.acquiredAt,
      paymentId: h.paymentId ? `${h.paymentId.slice(0, 8)}...` : 'N/A'
    }));

  res.json({
    space: publicSpace(space, req.user?.uid),
    history
  });
});

// Get Space Ownership History Only
app.get('/api/spaces/:id/history', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const allHistory = loadJSON(HISTORY_FILE, []);
  const history = allHistory
    .filter(h => h.spaceId === id)
    .sort((a, b) => new Date(b.acquiredAt) - new Date(a.acquiredAt))
    .map(h => ({
      historyId: h.historyId,
      spaceId: h.spaceId,
      ownerName: h.ownerName,
      amountPaid: h.amountPaid,
      acquiredAt: h.acquiredAt,
      paymentId: h.paymentId ? `${h.paymentId.slice(0, 8)}...` : 'N/A'
    }));

  res.json(history);
});

// ==========================================
// RETIRED: Free claims are no longer allowed.
// ==========================================

app.post('/api/spaces/:id/claim-free', authenticateToken, async (req, res) => {
  return res.status(400).json({ error: 'Free claims are no longer available. The minimum starting price is ₹25.' });
});

// ==========================================
// PAYMENT ORDER CREATION (Razorpay / Paid Claim / Takeover)
// ==========================================

app.post('/api/spaces/:id/create-order', authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { amount, imageUrl } = req.body;

  if (amount === undefined || amount === null || isNaN(amount)) {
    return res.status(400).json({ error: 'A valid bid amount in ₹ is required' });
  }

  const bidAmount = Math.floor(Number(amount));
  if (!Number.isFinite(bidAmount) || bidAmount < MIN_STARTING_PRICE) {
    return res.status(400).json({ error: `The minimum sale price is ₹${MIN_STARTING_PRICE}.` });
  }

  const spaces = loadJSON(SPACES_FILE, []);
  const space = spaces.find(s => s.number === id);

  if (!space) {
    return res.status(404).json({ error: `Space #${id} not found` });
  }

  // Bid validation rules
  if (space.status === 'occupied') {
    if (bidAmount <= space.currentPrice) {
      const minimumBid = Math.max(MIN_STARTING_PRICE, space.currentPrice + 1);
      return res.status(400).json({
        error: `Bid rejected: Amount must be greater than current price ₹${space.currentPrice}. Minimum required: ₹${minimumBid}`
      });
    }
  }

  const receipt = `rcpt_${id}_${Date.now()}`;
  const amountInPaise = bidAmount * 100;

  // Create a real Razorpay order whenever credentials are present.
  if (isRazorpayConfigured && !razorpay) {
    return res.status(503).json({ error: 'Razorpay could not initialize. Check your API keys and restart the server.' });
  }
  if (isRazorpayConfigured) {
    try {
      const order = await razorpay.orders.create({
        amount: amountInPaise,
        currency: 'INR',
        receipt,
        notes: {
          spaceId: String(id),
          uid: req.user.uid,
          bidAmount: String(bidAmount)
        }
      });

      return res.json({
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        keyId: process.env.RAZORPAY_KEY_ID,
        spaceId: id,
        bidAmount,
        isSimulated: false
      });
    } catch (err) {
      const gatewayMessage = err?.error?.description || err?.error?.reason || err?.message || 'Unknown Razorpay API error';
      console.error('Razorpay order creation failed:', {
        statusCode: err?.statusCode,
        code: err?.error?.code,
        description: gatewayMessage
      });
      return res.status(502).json({ error: `Razorpay could not create the order: ${gatewayMessage}` });
    }
  }

  if (isSimulationEnabled) {
    const simulatedOrderId = `order_sim_${Date.now()}_${uuidv4().slice(0, 6)}`;
    return res.json({
      orderId: simulatedOrderId,
      amount: amountInPaise,
      currency: 'INR',
      keyId: 'rzp_test_simulated',
      spaceId: id,
      bidAmount,
      isSimulated: true
    });
  }

  return res.status(503).json({ error: 'Razorpay is not configured. Add your Razorpay test or live keys to .env and restart the server.' });
});

// ==========================================
// VERIFY PAYMENT & ATOMIC SPACE TAKEOVER
// ==========================================

app.post('/api/spaces/:id/verify-payment', authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const {
    orderId,
    paymentId,
    signature,
    amount,
    imageUrl,
    description,
    isSimulated
  } = req.body;

  if (!orderId || !paymentId || amount === undefined || !imageUrl) {
    return res.status(400).json({ error: 'Missing required payment verification parameters' });
  }

  const bidAmount = Math.floor(Number(amount));
  if (!Number.isFinite(bidAmount) || bidAmount < MIN_STARTING_PRICE) {
    return res.status(400).json({ error: `The minimum sale price is ₹${MIN_STARTING_PRICE}.` });
  }
  const cleanDesc = description ? String(description).slice(0, 300).trim() : '';

  // Acquire Mutex Lock for this Space to prevent Race Conditions
  const releaseLock = await acquireSpaceLock(id);

  try {
    const spaces = loadJSON(SPACES_FILE, []);
    const spaceIndex = spaces.findIndex(s => s.number === id);

    if (spaceIndex === -1) {
      return res.status(404).json({ error: `Space #${id} not found` });
    }

    const space = spaces[spaceIndex];

    // CRITICAL ATOMIC RECHECK:
    // Verify that the space has not been overtaken by someone else during the checkout process
    if (space.status === 'occupied' && bidAmount <= space.currentPrice) {
      const minimumBid = Math.max(MIN_STARTING_PRICE, space.currentPrice + 1);
      return res.status(409).json({
        error: `Conflict: Space #${id} now costs ₹${space.currentPrice}. Your bid of ₹${bidAmount} is too low; minimum required is ₹${minimumBid}. Your transaction cannot be applied and funds are not captured.`
      });
    }

    // Verify payment using a server-created order and Razorpay's signed callback.
    if (isRazorpayConfigured) {
      if (isSimulated || !signature) {
        return res.status(400).json({ error: 'A verified Razorpay payment is required.' });
      }
      const generatedSignature = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');

      const expectedSignature = Buffer.from(generatedSignature, 'hex');
      const receivedSignature = /^[a-f0-9]{64}$/i.test(signature) ? Buffer.from(signature, 'hex') : Buffer.alloc(0);
      if (expectedSignature.length !== receivedSignature.length || !crypto.timingSafeEqual(expectedSignature, receivedSignature)) {
        return res.status(400).json({ error: 'Payment signature verification failed. Transaction rejected.' });
      }

      const [order, payment] = await Promise.all([
        razorpay.orders.fetch(orderId),
        razorpay.payments.fetch(paymentId)
      ]);
      if (
        order.id !== orderId || order.amount !== bidAmount * 100 || order.currency !== 'INR' ||
        order.status !== 'paid' || order.notes?.spaceId !== String(id) || order.notes?.uid !== req.user.uid ||
        payment.order_id !== orderId || payment.amount !== bidAmount * 100 ||
        payment.currency !== 'INR' || payment.status !== 'captured'
      ) {
        return res.status(400).json({ error: 'Razorpay payment is not captured for this space and amount.' });
      }
    } else {
      if (!isSimulationEnabled || !isSimulated || !orderId.startsWith('order_sim_') || !paymentId.startsWith('pay_sim_')) {
        return res.status(400).json({ error: 'Invalid payment identifiers' });
      }
    }

    const now = new Date().toISOString();
    const historyId = 'hist_' + uuidv4().replace(/-/g, '').slice(0, 16);

    // 1. Add permanent ownership record to ownershipHistory collection
    const allHistory = loadJSON(HISTORY_FILE, []);
    allHistory.push({
      historyId,
      spaceId: id,
      ownerId: req.user.uid,
      ownerName: req.user.displayName,
      imageUrl, // stored for audit, not shown in public history view
      description: cleanDesc,
      amountPaid: bidAmount,
      acquiredAt: now,
      paymentId,
      transactionStatus: 'completed'
    });
    await saveJSON(HISTORY_FILE, allHistory);

    // 2. Atomically update the space document (only latest owner info and image)
    space.currentOwnerId = req.user.uid;
    space.currentOwnerName = req.user.displayName;
    space.currentImageUrl = imageUrl;
    space.description = cleanDesc;
    space.currentPrice = bidAmount;
    space.lastPurchasedAt = now;
    space.takeoverCount = (space.takeoverCount || 0) + 1;
    space.status = 'occupied';

    await saveJSON(SPACES_FILE, spaces);

    // 3. Update user total spent
    const users = loadJSON(USERS_FILE, []);
    const userIndex = users.findIndex(u => u.uid === req.user.uid);
    if (userIndex !== -1) {
      users[userIndex].totalSpent = (users[userIndex].totalSpent || 0) + bidAmount;
      await saveJSON(USERS_FILE, users);
    }

    // 4. Broadcast live update to all 3D gallery clients via SSE
    broadcastEvent({ type: 'SPACE_UPDATED', space });

    res.json({
      success: true,
      message: `Space #${id} successfully acquired for ₹${bidAmount.toLocaleString('en-IN')}!`,
      space: publicSpace(space, req.user.uid)
    });
  } catch (err) {
    console.error('Payment processing error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    releaseLock();
  }
});

// ==========================================
// GALLERY STATISTICS
// ==========================================

app.get('/api/stats', (req, res) => {
  const spaces = loadJSON(SPACES_FILE, []);
  const allHistory = loadJSON(HISTORY_FILE, []);

  const totalSpaces = 400;
  const occupiedSpaces = spaces.filter(s => s.status === 'occupied').length;
  const availableSpaces = totalSpaces - occupiedSpaces;

  const totalTakeovers = spaces.reduce((acc, s) => acc + (s.takeoverCount || 0), 0);
  const totalMoneySpent = allHistory.reduce((acc, h) => acc + (Number(h.amountPaid) || 0), 0);

  // Highest priced space
  const highestPriced = [...spaces]
    .filter(s => s.status === 'occupied')
    .sort((a, b) => b.currentPrice - a.currentPrice)[0] || null;

  // Most frequently taken over space
  const mostTakenOver = [...spaces]
    .filter(s => (s.takeoverCount || 0) > 0)
    .sort((a, b) => (b.takeoverCount || 0) - (a.takeoverCount || 0))[0] || null;

  // Recent takeovers
  const recentTakeovers = [...allHistory]
    .sort((a, b) => new Date(b.acquiredAt) - new Date(a.acquiredAt))
    .slice(0, 8)
    .map(h => ({
      historyId: h.historyId,
      spaceId: h.spaceId,
      ownerName: h.ownerName,
      amountPaid: h.amountPaid,
      acquiredAt: h.acquiredAt
    }));

  res.json({
    totalSpaces,
    occupiedSpaces,
    availableSpaces,
    totalTakeovers,
    totalMoneySpent,
    highestPriced: highestPriced ? {
      number: highestPriced.number,
      wall: highestPriced.wall,
      currentPrice: highestPriced.currentPrice,
      ownerName: highestPriced.currentOwnerName,
      imageUrl: highestPriced.currentImageUrl
    } : null,
    mostTakenOver: mostTakenOver ? {
      number: mostTakenOver.number,
      wall: mostTakenOver.wall,
      takeoverCount: mostTakenOver.takeoverCount,
      currentPrice: mostTakenOver.currentPrice,
      ownerName: mostTakenOver.currentOwnerName
    } : null,
    recentTakeovers
  });
});

// Fallback to gallery.html for root navigation
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'gallery.html'));
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ error: status === 413 ? 'Image must be 10 MB or smaller.' : 'The image upload could not be processed.' });
  }
  if (err.message?.startsWith('Only JPG')) return res.status(400).json({ error: err.message });
  console.error('Unhandled request error:', err.message);
  res.status(500).json({ error: 'The request could not be completed. Please try again.' });
});

// Start Server
bootstrapFirestore().then(() => app.listen(PORT, () => {
  console.log(`===============================================`);
  console.log(`★ 400Wall Gallery Server running at: http://localhost:${PORT}`);
  console.log(`★ Total Spaces: 400 (Independent Bidding & Ownership)`);
  console.log(`★ Status: Ready for Multi-User Real-Time Interaction`);
  console.log(`===============================================`);
})).catch(err => {
  console.error('Firestore startup failed:', err.message);
  process.exitCode = 1;
});
