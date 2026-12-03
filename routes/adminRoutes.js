const express = require('express');
const {
  // 1. Dashboard
  getAdminStats,
  getAdminBootstrap,

  // 2. Mediators
  getAllMediators,
  getMediatorById,
  updateMediator,

  // 3. Sellers
  getAllSellers,
  getSellerById,
  getUnassignedSellers,
  assignSeller,
  updateSeller,

  // 4. Subscriptions
  getSubscriptionPlans,
  createSubscriptionPlan,
  updateSubscriptionPlan,
  deleteSubscriptionPlan,
  getSubscriptionTransactions,
  updateMediatorSubscription,
  getPendingSubscriptionPayments,
  approveMediatorSubscriptionPayment,
  rejectMediatorSubscriptionPayment,

  // 5. Verifications
  getMediatorVerifications,
  approveMediatorVerification,
  rejectMediatorVerification,

  // 6. Settings
  getReviews,
  createReview,
  updateReview,
  deleteReview,

  getContactEntries,
  updateContactStatus,
  deleteContactEntry,

  getClients,
  createClient,
  updateClient,
  deleteClient,

  getBlogs,
  createBlog,
  updateBlog,
  deleteBlog,

  getFAQs,
  createFAQ,
  updateFAQ,
  deleteFAQ,

  // 7. Profile
  getAdminProfile,
  updateAdminProfile,

  getAllProperties,
  createProperty,
  updateProperty,
  deleteProperty,
  getAllPromotionRequests,
  updatePromotionRequestStatus,
  getPromotionSettings,
  updatePromotionSettings,

  // Buyer Enquiries
  getAllEnquiries,
  updateAdminEnquiryStatus,
  deleteAdminEnquiry,

  // Analytics
  getAdminAnalytics,

  // Page Settings & Terms
  getPageSettings,
  updatePageSettings,

  // Employee / Staff Management
  getEmployees,
  createEmployee,
  updateEmployeePassword,
  updateEmployeeStatus,
  deleteEmployee,
} = require('../controllers/adminController');
const {
  getAdminGroupPayments,
  updateAdminGroupSettings,
  deleteAdminGroupPayment,
} = require('../controllers/groupController');
const { protect } = require('../middleware/authMiddleware');
const { authorizeRoles } = require('../middleware/roleMiddleware');
const { ROLES } = require('../models/User');

const router = express.Router();

// Role Guards
const superAdminOnly = authorizeRoles(ROLES.SUPER_ADMIN);
const adminOrEmployee = authorizeRoles(ROLES.SUPER_ADMIN, ROLES.EMPLOYEE);

// Apply authentication on all routes
router.use(protect);

// 1. Dashboard Overview Stats & Analytics & Composite Bootstrap
router.get('/bootstrap', adminOrEmployee, getAdminBootstrap);
router.get('/stats', adminOrEmployee, getAdminStats);
router.get('/analytics', adminOrEmployee, getAdminAnalytics);

// 2. Mediators Management (Accessible to Super Admin & Employee)
router.get('/mediators', adminOrEmployee, getAllMediators);
router.get('/mediators/:id', adminOrEmployee, getMediatorById);
router.put('/mediators/:id', adminOrEmployee, updateMediator);

// 3. Sellers Management (Accessible to Super Admin & Employee)
router.get('/sellers', adminOrEmployee, getAllSellers);
router.get('/sellers/unassigned', adminOrEmployee, getUnassignedSellers);
router.get('/sellers/:id', adminOrEmployee, getSellerById);
router.put('/sellers/:id/assign', adminOrEmployee, assignSeller);
router.put('/sellers/:id', adminOrEmployee, updateSeller);

// 4. Subscription Management (SUPER_ADMIN ONLY)
router.get('/subscriptions/plans', superAdminOnly, getSubscriptionPlans);
router.post('/subscriptions/plans', superAdminOnly, createSubscriptionPlan);
router.put('/subscriptions/plans/:id', superAdminOnly, updateSubscriptionPlan);
router.delete('/subscriptions/plans/:id', superAdminOnly, deleteSubscriptionPlan);
router.get('/subscriptions/transactions', superAdminOnly, getSubscriptionTransactions);
router.put('/subscriptions/mediator/:id', superAdminOnly, updateMediatorSubscription);
router.get('/subscriptions/pending', superAdminOnly, getPendingSubscriptionPayments);
router.put('/subscriptions/mediator/:id/approve', superAdminOnly, approveMediatorSubscriptionPayment);
router.put('/subscriptions/mediator/:id/reject', superAdminOnly, rejectMediatorSubscriptionPayment);

// 5. Verification Management (SUPER_ADMIN ONLY)
router.get('/verifications', superAdminOnly, getMediatorVerifications);
router.put('/verifications/:id/approve', superAdminOnly, approveMediatorVerification);
router.put('/verifications/:id/reject', superAdminOnly, rejectMediatorVerification);

// 6. Settings Management (Accessible to Super Admin & Employee)
// 6A. Reviews
router.get('/settings/reviews', adminOrEmployee, getReviews);
router.post('/settings/reviews', adminOrEmployee, createReview);
router.put('/settings/reviews/:id', adminOrEmployee, updateReview);
router.delete('/settings/reviews/:id', adminOrEmployee, deleteReview);

// 6B. Contact Us Form Entries
router.get('/settings/contacts', adminOrEmployee, getContactEntries);
router.put('/settings/contacts/:id/status', adminOrEmployee, updateContactStatus);
router.delete('/settings/contacts/:id', adminOrEmployee, deleteContactEntry);

// 6C. Clients
router.get('/settings/clients', adminOrEmployee, getClients);
router.post('/settings/clients', adminOrEmployee, createClient);
router.put('/settings/clients/:id', adminOrEmployee, updateClient);
router.delete('/settings/clients/:id', adminOrEmployee, deleteClient);

// 6D. Blogs
router.get('/settings/blogs', adminOrEmployee, getBlogs);
router.post('/settings/blogs', adminOrEmployee, createBlog);
router.put('/settings/blogs/:id', adminOrEmployee, updateBlog);
router.delete('/settings/blogs/:id', adminOrEmployee, deleteBlog);

// 6E. FAQ Questions
router.get('/settings/faqs', adminOrEmployee, getFAQs);
router.post('/settings/faqs', adminOrEmployee, createFAQ);
router.put('/settings/faqs/:id', adminOrEmployee, updateFAQ);
router.delete('/settings/faqs/:id', adminOrEmployee, deleteFAQ);

// 6F. Dynamic Page & Terms Settings
router.get('/settings/pages', adminOrEmployee, getPageSettings);
router.put('/settings/pages', adminOrEmployee, updatePageSettings);

// 7. Profile (Accessible to Super Admin & Employee for their own account)
router.get('/profile', adminOrEmployee, getAdminProfile);
router.put('/profile', adminOrEmployee, updateAdminProfile);

// Properties (View, create, update, and delete - Accessible to Super Admin & Employee)
router.get('/properties', adminOrEmployee, getAllProperties);
router.post('/properties', adminOrEmployee, createProperty);
router.put('/properties/:id', adminOrEmployee, updateProperty);
router.delete('/properties/:id', adminOrEmployee, deleteProperty);

// Promotions Management (SUPER_ADMIN ONLY)
router.get('/promotions', superAdminOnly, getAllPromotionRequests);
router.put('/promotions/:id/status', superAdminOnly, updatePromotionRequestStatus);
router.get('/promotion-settings', superAdminOnly, getPromotionSettings);
router.put('/promotion-settings', superAdminOnly, updatePromotionSettings);

// 8. Buyer Enquiries & Leads Management (Accessible to Super Admin & Employee)
router.get('/enquiries', adminOrEmployee, getAllEnquiries);
router.put('/enquiries/:id/status', adminOrEmployee, updateAdminEnquiryStatus);
router.delete('/enquiries/:id', adminOrEmployee, deleteAdminEnquiry);

// 9. Employee & Staff Management (SUPER_ADMIN ONLY)
router.get('/employees', superAdminOnly, getEmployees);
router.post('/employees', superAdminOnly, createEmployee);
router.put('/employees/:id/password', superAdminOnly, updateEmployeePassword);
router.put('/employees/:id/status', superAdminOnly, updateEmployeeStatus);
router.delete('/employees/:id', superAdminOnly, deleteEmployee);

// 10. Group Registration Payments & Settings (SUPER_ADMIN ONLY)
router.get('/group-payments', superAdminOnly, getAdminGroupPayments);
router.put('/group-settings', superAdminOnly, updateAdminGroupSettings);
router.delete('/group-payments/:id', superAdminOnly, deleteAdminGroupPayment);

module.exports = router;
