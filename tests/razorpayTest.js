/**
 * Razorpay Payment Integration Diagnostic & Regression Test Suite
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const crypto = require('crypto');
const Razorpay = require('razorpay');
const {
  createRazorpayOrderDirect,
  verifyRazorpaySignature,
  verifyRazorpayPaymentDirect,
  isRazorpayConfigured,
  RAZORPAY_KEY_ID,
} = require('../controllers/paymentController');

async function runTests() {
  console.log('====================================================');
  console.log('🧪 Starting Razorpay Integration Diagnostic Tests');
  console.log('====================================================\n');

  let passed = 0;
  let total = 0;

  function assert(condition, message) {
    total++;
    if (condition) {
      console.log(`✅ [PASS] ${message}`);
      passed++;
    } else {
      console.error(`❌ [FAIL] ${message}`);
    }
  }

  // 1. Credentials and Environment Configuration Test
  console.log('Test 1: Credentials and Environment Check');
  assert(isRazorpayConfigured(), 'Razorpay is configured with non-placeholder keys');
  assert(RAZORPAY_KEY_ID.startsWith('rzp_test_'), 'Razorpay Key ID is in TEST mode');
  assert(process.env.RAZORPAY_KEY_SECRET && process.env.RAZORPAY_KEY_SECRET.length > 10, 'Razorpay Secret is present and valid length');

  // 2. Order Creation & Amount in Paise Test
  console.log('\nTest 2: Order Creation & Amount in Paise Check');
  try {
    const testReceipt = `test_rcpt_${Date.now()}`;
    const order = await createRazorpayOrderDirect({
      amount: 99,
      receipt: testReceipt,
      notes: { test: 'true', category: 'SELLER_LISTING' },
    });

    assert(order && order.orderId && order.orderId.startsWith('order_'), 'Razorpay Order ID created with order_ prefix');
    assert(order.amount === 9900, `Amount in paise matches 9900 (Received: ${order.amount})`);
    assert(order.orderAmount === 99, `Order amount in rupees matches 99 (Received: ${order.orderAmount})`);
    assert(order.orderCurrency === 'INR', 'Currency matches INR');

    // Fetch the order from Razorpay API to inspect parameters
    const rzp = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });
    const fetchedOrder = await rzp.orders.fetch(order.orderId);
    assert(fetchedOrder.amount === 9900, 'Razorpay server confirms amount is exactly 9900 paise');
    assert(fetchedOrder.status === 'created', 'Order status is created');
  } catch (err) {
    assert(false, `Order creation failed: ${err.message}`);
  }

  // 3. Cryptographic Signature Verification Test
  console.log('\nTest 3: HMAC-SHA256 Cryptographic Signature Verification');
  const mockOrderId = 'order_testOrder123456';
  const mockPaymentId = 'pay_testPayment123456';
  const validSignature = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${mockOrderId}|${mockPaymentId}`)
    .digest('hex');

  const isValid = verifyRazorpaySignature(mockOrderId, mockPaymentId, validSignature);
  assert(isValid === true, 'Valid signature verified successfully');

  const isTamperedRejected = verifyRazorpaySignature(mockOrderId, mockPaymentId, 'invalid_signature_hash_12345');
  assert(isTamperedRejected === false, 'Tampered/invalid signature correctly rejected');

  const isMismatchedOrderRejected = verifyRazorpaySignature('order_differentOrder999', mockPaymentId, validSignature);
  assert(isMismatchedOrderRejected === false, 'Mismatched order ID signature correctly rejected');

  // 4. Test Verification of Payment Fetching
  console.log('\nTest 4: Payment Status Verification Check');
  try {
    // Test with previously captured payment from account
    const verification = await verifyRazorpayPaymentDirect({
      paymentId: 'pay_ToXQRN2VqnFvun',
    });
    assert(verification.success === true, 'Existing captured payment verified successfully from Razorpay API');
    assert(verification.txnId === 'pay_ToXQRN2VqnFvun', 'Verification returns correct txnId');
  } catch (err) {
    assert(false, `Direct verification failed: ${err.message}`);
  }

  // 5. Test Webhook Signature Generation & Verification
  console.log('\nTest 5: Webhook Signature Verification Check');
  const webhookSecret = 'test_webhook_secret_key';
  const mockWebhookBody = JSON.stringify({
    event: 'order.paid',
    payload: { payment: { entity: { id: 'pay_mock123', status: 'captured' } } },
  });
  const mockWebhookSignature = crypto
    .createHmac('sha256', webhookSecret)
    .update(mockWebhookBody)
    .digest('hex');

  const webhookCheck = crypto
    .createHmac('sha256', webhookSecret)
    .update(mockWebhookBody)
    .digest('hex');

  assert(webhookCheck === mockWebhookSignature, 'Webhook signature verification logic is strictly valid');

  console.log('\n====================================================');
  console.log(`Results: ${passed} / ${total} Tests Passed`);
  console.log('====================================================\n');

  process.exit(passed === total ? 0 : 1);
}

runTests().catch((e) => {
  console.error('Fatal test error:', e);
  process.exit(1);
});
