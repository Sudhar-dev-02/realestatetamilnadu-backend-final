const express = require('express');
const router = express.Router();
const {
  getGroupSettings,
  createGroupOrder,
  verifyGroupPayment,
  recordGroupFailedPayment,
} = require('../controllers/groupController');

// Public Group Registration & Payment Routes
router.get('/settings', getGroupSettings);
router.post('/create-order', createGroupOrder);
router.post('/verify-payment', verifyGroupPayment);
router.post('/record-failed', recordGroupFailedPayment);

module.exports = router;

