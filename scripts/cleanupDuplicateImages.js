const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Property } = require('../models/Property');

const runImageCleanup = async () => {
  try {
    const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI;
    if (!mongoUri) {
      console.error('[ERROR] MONGODB_URI not found in backend/.env');
      process.exit(1);
    }

    console.log('[INFO] Connecting to MongoDB...');
    await mongoose.connect(mongoUri);
    console.log('[INFO] Connected successfully.');

    const properties = await Property.find({});
    console.log(`[INFO] Found ${properties.length} properties to inspect.`);

    let updatedCount = 0;
    let duplicateRemovedCount = 0;
    let base64ConvertedCount = 0;

    for (const prop of properties) {
      let isModified = false;
      const originalCount = (prop.images || []).length;

      // Deduplicate images
      if (Array.isArray(prop.images) && prop.images.length > 0) {
        const uniqueSet = new Set();
        const cleanedImages = [];

        for (const raw of prop.images) {
          if (!raw || typeof raw !== 'string') continue;
          let clean = raw.trim().replace(/\\/g, '/');
          if (clean.startsWith('blob:') || clean === '') continue;

          // Convert Base64 if found
          if (clean.startsWith('data:image/')) {
            try {
              const matches = clean.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
              if (matches) {
                const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
                const base64Data = matches[2];
                const fileName = `prop_b64_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`;
                const uploadDir = path.join(__dirname, '..', 'uploads', 'properties');
                if (!fs.existsSync(uploadDir)) {
                  fs.mkdirSync(uploadDir, { recursive: true });
                }
                const filePath = path.join(uploadDir, fileName);
                fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
                clean = `/uploads/properties/${fileName}`;
                base64ConvertedCount++;
                isModified = true;
              }
            } catch (err) {
              console.error(`[WARN] Failed to convert base64 image for property ${prop._id}:`, err.message);
            }
          }

          if (!uniqueSet.has(clean)) {
            uniqueSet.add(clean);
            cleanedImages.push(clean);
          } else {
            duplicateRemovedCount++;
            isModified = true;
          }
        }

        if (cleanedImages.length !== originalCount) {
          prop.images = cleanedImages;
          isModified = true;
        }
      }

      // Check floorPlanUrl
      if (prop.floorPlanUrl && typeof prop.floorPlanUrl === 'string' && prop.floorPlanUrl.startsWith('data:image/')) {
        try {
          const matches = prop.floorPlanUrl.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
          if (matches) {
            const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
            const base64Data = matches[2];
            const fileName = `floor_b64_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`;
            const uploadDir = path.join(__dirname, '..', 'uploads', 'properties');
            if (!fs.existsSync(uploadDir)) {
              fs.mkdirSync(uploadDir, { recursive: true });
            }
            const filePath = path.join(uploadDir, fileName);
            fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
            prop.floorPlanUrl = `/uploads/properties/${fileName}`;
            base64ConvertedCount++;
            isModified = true;
          }
        } catch (err) {
          console.error(`[WARN] Failed to convert base64 floor plan for property ${prop._id}:`, err.message);
        }
      }

      if (isModified) {
        await prop.save();
        updatedCount++;
      }
    }

    console.log('\n================ CLEANUP SUMMARY ================');
    console.log(`Total Properties Scanned:    ${properties.length}`);
    console.log(`Properties Updated:          ${updatedCount}`);
    console.log(`Duplicate Images Removed:    ${duplicateRemovedCount}`);
    console.log(`Base64 Images Saved to Disk: ${base64ConvertedCount}`);
    console.log('=================================================\n');

    await mongoose.disconnect();
    console.log('[INFO] MongoDB disconnected. Cleanup completed successfully!');
    process.exit(0);
  } catch (error) {
    console.error('[ERROR] Image cleanup failed:', error);
    process.exit(1);
  }
};

runImageCleanup();
