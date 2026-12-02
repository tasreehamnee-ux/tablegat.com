require('dotenv').config();
const { initDatabase } = require('./src/db');
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT || 3000);
const app = createApp();

async function startLocalServer() {
  try {
    await initDatabase();
  } catch (err) {
    console.error('[Startup Warning] Database init deferred:', err.message);
  }
  app.listen(PORT, () => {
    console.log(`\n=============================================================`);
    console.log(`  بوابة التبليغات والكتب الرسمية تعمل الآن على:`);
    console.log(`  http://localhost:${PORT}`);
    console.log(`=============================================================\n`);
  });
}

// Only bind a listening port when run directly (not when imported by Vercel)
if (require.main === module) {
  startLocalServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = app;
