# 400Wall — Interactive 3D Digital Gallery & Real-Time Bidding

A high-performance, multiplayer 3D digital gallery built on **Three.js** and **Node.js Express**, featuring **400 independently priced and owned spaces** across four walls. Authenticated users can claim empty spaces with a starting price of at least ₹25 or take over occupied spaces by placing competitive bids with verified payments.

---

## 🏛️ System Overview

1. **400 Unique Spaces**:
   - Exactly 400 image frames (#1 to #400), 100 on each wall (Front, Left, Right, Back).
   - Starts with all 400 spaces empty at ₹0 starting price.
   - Independent pricing: Each space has its own price, owner, and history. No space affects any other space.
   - Zero hardcoded maximum bid limit.

2. **User Authentication**:
   - Firebase Authentication for Google Sign-In, Email/Password sign-up and login, and password reset.
   - User profile tracking: Unique User ID (`usr_...`), display name, avatar, account creation date, spaces currently owned, spaces previously owned, and total amount spent.
   - Visitors can freely browse and explore in 3D; authentication is prompted when claiming, bidding, or uploading.

3. **Claiming Empty Spaces**:
   - Minimum starting price to claim an empty space: ₹25.
   - Users can set a higher starting price.
   - Image upload (JPG, JPEG, PNG, WebP) with automatic EXIF metadata stripping and 4:3 frame fitting preview.

4. **Competitive Space Takeovers**:
   - Users can take over an occupied space by bidding **strictly greater than the current price**.
   - The server serializes takeovers within one running server process and rechecks the current price before applying a verified payment.
   - Prominent takeover notice:
     > *"Your image will replace the current image in this space. The previous owner's name and payment history will remain in the space's history, but their image will no longer be displayed."*
   - Only the target space is updated; the other 399 spaces remain completely unaffected.

5. **Permanent Ownership History**:
   - Ownership history is stored in Firestore. On first startup, local JSON records are imported only when all three Firestore collections are empty; a timestamped local backup is created first.
   - Displays previous owners' names, payment amounts (in ₹), and acquisition dates/times.
   - **Strictly does NOT display previous owners' images**, maintaining privacy and visual cleanliness.

6. **Payment System (Razorpay & Sandbox Mode)**:
   - Integrated with Razorpay Standard Checkout SDK for India (UPI, Cards, Netbanking).
   - Server-side order creation (`/api/spaces/:id/create-order`) and cryptographic HMAC-SHA256 signature verification (`/api/spaces/:id/verify-payment`).
   - Built-in zero-friction test sandbox: works out-of-the-box before adding live merchant credentials, and seamlessly switches to live gateway when keys are populated in `.env`.

7. **3D Experience & UI**:
   - Contemporary 3D gallery with dynamic lighting, night celestial dome, and kinetic centerpiece.
   - Controls: WASD glide, Space/Shift elevation, Ctrl sprint, Mouse pointer lock, Aerial Overview mode (`O`), and Mobile touch joystick.
   - Real-time Server-Sent Events (SSE): When any user buys a space, every open browser tab updates the 3D texture and detail panel instantly without reloading.
   - Interactive Analytics Dashboard: Total takeovers, total money spent, highest-priced space, most contested space, and recent activity feed.

---

## 🚀 Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment (`.env`)
Create or edit `.env`:
```env
PORT=3000
NODE_ENV=development
JWT_SECRET=Generate-a-unique-secret-of-at-least-32-bytes

# Razorpay Configuration (https://dashboard.razorpay.com/app/keys)
RAZORPAY_KEY_ID=rzp_test_YourKeyHere
RAZORPAY_KEY_SECRET=YourSecretHere

# Set true to allow simulated payments when live keys are not configured
ENABLE_SIMULATED_PAYMENTS=true
```

### 3. Start the Server
```bash
npm start
```

### 4. Configure Firebase Authentication
- In Firebase Console, enable **Email/Password** and **Google** under Authentication → Sign-in method.
- Add your app's local and production hostnames under Authentication → Settings → Authorized domains.
- Copy the Firebase Web app config into `firebase-config.js`.
- Create a Cloud Firestore database in the same Firebase project.
- Configure `GOOGLE_APPLICATION_CREDENTIALS` and `FIREBASE_PROJECT_ID` for the server's Firebase Admin SDK. Keep the service-account JSON out of this repository.
- Set a private, random `JWT_SECRET` (for example, run `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`). Never use a sample secret.
- Deploy `firestore.rules`. Browser access is denied; the server uses the Firebase Admin SDK after verifying Firebase sign-in.
- The first server start imports `data/*.json` only if Firestore has no spaces, users, or history. Keep the generated `data-backup-before-firestore-*` folder as a backup.

Open your browser and visit:
```
http://localhost:3000
```

---

## Verification notes

`test_integration.js` and `reset_gallery.js` are legacy local-JSON scripts and do not operate on Firestore. Do not use them to validate or reset the Firestore-backed gallery. `node --check server.js` checks backend syntax; a safe Firestore integration test still needs to be written before launch.

---

## 📁 Project Structure

```
├── gallery.html           # Upgraded 3D gallery with glassmorphism UI & Three.js engine
├── server.js              # Express backend with atomic locking, Razorpay & auth
├── firebase-config.js     # Client Firebase configuration template
├── firestore.rules        # Denies browser access; server Admin SDK owns data access
├── storage.rules          # Security rules for Firebase Storage
├── test_integration.js    # Comprehensive automated test suite
├── reset_gallery.js       # Database initialization & reset script
├── data/
│   ├── spaces.json        # 400 space records with current owner & price
│   ├── ownershipHistory.json # Immutable permanent takeover history
│   └── users.json         # User profiles & total expenditure
└── uploads/               # Uploaded artwork storage (clean EXIF-stripped images)
```
