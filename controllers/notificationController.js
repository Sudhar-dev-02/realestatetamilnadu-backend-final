const { Notification } = require('../models/Notification');
const { hydrateNotificationsForUser } = require('../services/notificationService');
const { sendSuccess, sendError } = require('../utils/apiResponse');

/**
 * @desc    Get Logged-in User's Notifications (LinkedIn-style grouped activity feed)
 * @route   GET /api/notifications
 * @access  Private (MEDIATOR, SELLER, SUPER_ADMIN, EMPLOYEE, BUYER)
 */
const getMyNotifications = async (req, res, next) => {
  try {
    // Hydrate from existing property enquiries/views on first load if empty
    await hydrateNotificationsForUser(req.user);

    const limit = Math.min(50, parseInt(req.query.limit, 10) || 30);
    const filter = { recipient: req.user._id };
    if (req.query.unreadOnly === 'true') {
      filter.isRead = false;
    }

    const [notifications, unreadCount, totalCount] = await Promise.all([
      Notification.find(filter)
        .populate('property', 'title city price images propertyType status viewsCount')
        .sort({ lastActivityAt: -1, createdAt: -1 })
        .limit(limit)
        .lean(),
      Notification.countDocuments({ recipient: req.user._id, isRead: false }),
      Notification.countDocuments({ recipient: req.user._id }),
    ]);

    return sendSuccess(res, 'Notifications retrieved successfully', {
      notifications,
      unreadCount,
      totalCount,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Mark a single notification as read
 * @route   PUT /api/notifications/:id/read
 * @access  Private
 */
const markNotificationRead = async (req, res, next) => {
  try {
    const notif = await Notification.findOneAndUpdate(
      { _id: req.params.id, recipient: req.user._id },
      { $set: { isRead: true } },
      { new: true }
    );

    if (!notif) {
      return sendError(res, 'Notification not found', 404);
    }

    const unreadCount = await Notification.countDocuments({
      recipient: req.user._id,
      isRead: false,
    });

    return sendSuccess(res, 'Notification marked as read', {
      notification: notif,
      unreadCount,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Mark all notifications as read for current user
 * @route   PUT /api/notifications/read-all
 * @access  Private
 */
const markAllNotificationsRead = async (req, res, next) => {
  try {
    await Notification.updateMany(
      { recipient: req.user._id, isRead: false },
      { $set: { isRead: true } }
    );

    return sendSuccess(res, 'All notifications marked as read', { unreadCount: 0 });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Delete / dismiss a notification
 * @route   DELETE /api/notifications/:id
 * @access  Private
 */
const deleteNotification = async (req, res, next) => {
  try {
    const deleted = await Notification.findOneAndDelete({
      _id: req.params.id,
      recipient: req.user._id,
    });

    if (!deleted) {
      return sendError(res, 'Notification not found', 404);
    }

    const unreadCount = await Notification.countDocuments({
      recipient: req.user._id,
      isRead: false,
    });

    return sendSuccess(res, 'Notification dismissed', { unreadCount });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
};

