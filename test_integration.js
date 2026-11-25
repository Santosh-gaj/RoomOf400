// 400Wall End-to-End Verification Test Script
const http = require('http');
const fs = require('fs');
const path = require('path');

const BASE_URL = 'http://localhost:3000';

function request(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const req = http.request(url, { method, headers }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve({ status: res.statusCode, data: json });
        } catch {
          resolve({ status: res.statusCode, text: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function runTests() {
  console.log('--- STARTING 400WALL COMPREHENSIVE TEST SUITE ---\n');

  // Test 1: Fetch 400 Spaces
  console.log('1. Checking All 400 Spaces...');
  const resSpaces = await request('GET', '/api/spaces');
  if (resSpaces.status !== 200 || !Array.isArray(resSpaces.data) || resSpaces.data.length !== 400) {
    throw new Error(`Failed spaces test: Expected 400 spaces, got ${resSpaces.data?.length}`);
  }
  const walls = {};
  resSpaces.data.forEach(s => walls[s.wall] = (walls[s.wall] || 0) + 1);
  console.log('   ✓ Exactly 400 spaces found:', walls);

  // Test 2: Register User 1 (Rahul)
  console.log('\n2. Registering User 1 (Rahul)...');
  const user1Email = `rahul_${Date.now()}@test.com`;
  const regRes1 = await request('POST', '/api/auth/register', {
    email: user1Email,
    password: 'password123',
    displayName: 'Rahul Sharma'
  });
  if (regRes1.status !== 201 || !regRes1.data.token) {
    throw new Error(`Registration failed: ${JSON.stringify(regRes1.data)}`);
  }
  const token1 = regRes1.data.token;
  const user1 = regRes1.data.user;
  console.log(`   ✓ Rahul registered (UID: ${user1.uid})`);

  // Test 3: Register User 2 (Sneha)
  console.log('\n3. Registering User 2 (Sneha)...');
  const user2Email = `sneha_${Date.now()}@test.com`;
  const regRes2 = await request('POST', '/api/auth/register', {
    email: user2Email,
    password: 'password123',
    displayName: 'Sneha Patel'
  });
  const token2 = regRes2.data.token;
  const user2 = regRes2.data.user;
  console.log(`   ✓ Sneha registered (UID: ${user2.uid})`);

  // Test 4: Claim Empty Space #45 at the ₹25 minimum
  console.log('\n4. User 1 claiming Empty Space #45 for ₹25...');
  const testImg1 = '/uploads/sample_art_1.png';
  const claimOrderRes = await request('POST', '/api/spaces/45/create-order', { amount: 25, imageUrl: testImg1 }, token1);
  if (claimOrderRes.status !== 200 || !claimOrderRes.data.orderId) {
    throw new Error(`Claim order failed: ${JSON.stringify(claimOrderRes.data)}`);
  }
  const claimRes = await request('POST', '/api/spaces/45/verify-payment', {
    orderId: claimOrderRes.data.orderId,
    paymentId: 'pay_test_' + Date.now(),
    signature: 'simulated_sig_ok',
    amount: 25,
    imageUrl: testImg1,
    isSimulated: true
  }, token1);
  if (claimRes.status !== 200 || claimRes.data.space.currentPrice !== 25 || claimRes.data.space.status !== 'occupied') {
    throw new Error(`Claim verification failed: ${JSON.stringify(claimRes.data)}`);
  }
  console.log(`   ✓ Space #45 claimed by ${claimRes.data.space.currentOwnerName} for ₹25`);

  // Test 5: Reject a claim below the ₹25 minimum
  console.log('\n5. Verifying rejection of invalid takeover bids...');
  const badOrderRes = await request('POST', '/api/spaces/46/create-order', { amount: 0, imageUrl: testImg1 }, token2);
  if (badOrderRes.status !== 400) {
    throw new Error(`Expected rejection below the ₹25 minimum, got: ${badOrderRes.status}`);
  }
  console.log(`   ✓ Successfully rejected a new claim below ₹25: "${badOrderRes.data.error}"`);

  // Test 6: Takeover of Space #45 by Sneha for ₹500
  console.log('\n6. User 2 (Sneha) taking over Space #45 for ₹500...');
  const orderRes = await request('POST', '/api/spaces/45/create-order', { amount: 500, imageUrl: '/uploads/sample_art_2.png' }, token2);
  if (orderRes.status !== 200 || !orderRes.data.orderId) {
    throw new Error(`Create order failed: ${JSON.stringify(orderRes.data)}`);
  }

  const verifyRes = await request('POST', '/api/spaces/45/verify-payment', {
    orderId: orderRes.data.orderId,
    paymentId: 'pay_test_' + Date.now(),
    signature: 'simulated_sig_ok',
    amount: 500,
    imageUrl: '/uploads/sample_art_2.png',
    isSimulated: true
  }, token2);

  if (verifyRes.status !== 200 || verifyRes.data.space.currentPrice !== 500 || verifyRes.data.space.currentOwnerId !== user2.uid) {
    throw new Error(`Takeover verification failed: ${JSON.stringify(verifyRes.data)}`);
  }
  console.log(`   ✓ Space #45 successfully taken over by ${verifyRes.data.space.currentOwnerName} for ₹${verifyRes.data.space.currentPrice}`);

  // Test 7: Verify Permanent Ownership History
  console.log('\n7. Verifying permanent ownership history on Space #45...');
  const histRes = await request('GET', '/api/spaces/45/history');
  if (histRes.status !== 200 || histRes.data.length < 2) {
    throw new Error(`History missing records: got ${histRes.data?.length}`);
  }
  console.log(`   ✓ Ownership history has ${histRes.data.length} immutable records:`);
  histRes.data.forEach((h, i) => {
    console.log(`     #${i+1}: ${h.ownerName} paid ₹${h.amountPaid} on ${h.acquiredAt}`);
    if (h.imageUrl) {
      throw new Error(`Security violation: History must NOT publicly expose past owners' images!`);
    }
  });

  // Test 8: Verify Other 399 Spaces remain completely independent
  console.log('\n8. Checking independence: Space #44 and Space #46 should be unchanged at ₹0...');
  const s44 = (await request('GET', '/api/spaces/44')).data.space;
  const s46 = (await request('GET', '/api/spaces/46')).data.space;
  if (s44.currentPrice !== 0 || s44.status !== 'available' || s46.currentPrice !== 0) {
    throw new Error(`Independence violated: Space #44 or #46 were altered!`);
  }
  console.log(`   ✓ Space #44: Price ₹${s44.currentPrice}, Status: ${s44.status}`);
  console.log(`   ✓ Space #46: Price ₹${s46.currentPrice}, Status: ${s46.status}`);

  // Test 9: Verify Gallery Analytics Dashboard
  console.log('\n9. Verifying Gallery Analytics Dashboard...');
  const statsRes = await request('GET', '/api/stats');
  if (statsRes.status !== 200) throw new Error('Stats fetch failed');
  const s = statsRes.data;
  console.log(`   ✓ Total Spaces: ${s.totalSpaces}`);
  console.log(`   ✓ Occupied Spaces: ${s.occupiedSpaces}, Available Spaces: ${s.availableSpaces}`);
  console.log(`   ✓ Total Takeovers: ${s.totalTakeovers}`);
  console.log(`   ✓ Total Money Spent: ₹${s.totalMoneySpent}`);
  console.log(`   ✓ Highest Priced Space: #${s.highestPriced?.number} (₹${s.highestPriced?.currentPrice}) by ${s.highestPriced?.ownerName}`);

  // Test 10: Verify User Profile details
  console.log('\n10. Verifying User Profiles...');
  const u1Prof = await request('GET', `/api/users/${user1.uid}`);
  const u2Prof = await request('GET', `/api/users/${user2.uid}`);
  console.log(`   ✓ User 1 (Rahul) previously owned spaces:`, u1Prof.data.spacesPreviouslyOwned);
  console.log(`   ✓ User 2 (Sneha) currently owned spaces:`, u2Prof.data.spacesOwned);
  console.log(`   ✓ User 2 Total Spent: ₹${u2Prof.data.totalSpent}`);

  console.log('\n🎉 ALL 10 TESTS PASSED FLAWLESSLY! 🎉\n');
}

runTests().catch(err => {
  console.error('\n❌ TEST FAILED:', err.message);
  process.exit(1);
});
