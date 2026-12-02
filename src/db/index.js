const path = require('path');
const bcrypt = require('bcryptjs');
const { FirestoreRestStore } = require('./firestoreRestStore');
const { LocalStore } = require('./localStore');

let storeInstance = null;
let initPromise = null;
let firebaseStatus = {
  mode: 'uninitialized',
  projectId: null,
  storageBucket: null,
  storageMode: 'local_private',
  isServerless: Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME),
  message: ''
};

function loadFirebaseRestAuthConfig() {
  const projectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  const apiKey = (process.env.FIREBASE_WEB_API_KEY || '').trim();
  const serverEmail = (process.env.FIREBASE_SERVER_EMAIL || '').trim();
  const serverPassword = (process.env.FIREBASE_SERVER_PASSWORD || '').trim();

  if (projectId && apiKey && serverEmail && serverPassword) {
    return { projectId, apiKey, serverEmail, serverPassword };
  }
  return null;
}

async function _doInitDatabase() {
  const restConfig = loadFirebaseRestAuthConfig();

  if (restConfig) {
    storeInstance = new FirestoreRestStore(restConfig);
    firebaseStatus = {
      mode: 'firebase',
      projectId: restConfig.projectId,
      storageBucket: null,
      storageMode: 'firestore_rest_blob',
      source: 'FIREBASE_AUTH_REST',
      isServerless: Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME),
      message: `متصل بـ Firebase Cloud Firestore (المشروع: ${restConfig.projectId}) عبر مصادقة الخادم الآمنة.`
    };
    console.log(`[Firebase] Connected via Firestore REST Auth (Project: ${restConfig.projectId})`);
  } else {
    const isServerless = Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
    if (isServerless) {
      throw new Error(
        'لم يتم ضبط متغيرات Firebase بعد! أضف FIREBASE_PROJECT_ID و FIREBASE_WEB_API_KEY و FIREBASE_SERVER_EMAIL و FIREBASE_SERVER_PASSWORD في إعدادات Environment Variables على الاستضافة ثم أعد النشر.'
      );
    }

    const localDbPath = path.resolve(process.cwd(), 'storage', 'local-firestore-preview.json');
    storeInstance = new LocalStore(localDbPath);
    firebaseStatus = {
      mode: 'local_preview',
      projectId: null,
      storageBucket: null,
      storageMode: 'local_private',
      source: null,
      isServerless: false,
      message: 'الوضع التجريبي المحلي مفعّل مؤقتاً — أضف متغيرات Firebase للاتصال الفوري بـ Cloud Firestore.'
    };
    console.log('[Firebase] No Firebase credentials found — running in local preview mode.');
  }

  await seedDefaultAdmin(storeInstance);
  return storeInstance;
}

function initDatabase() {
  if (storeInstance) return Promise.resolve(storeInstance);
  if (!initPromise) {
    initPromise = _doInitDatabase().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function seedDefaultAdmin(store) {
  const users = await store.listUsers();
  const hasAdmin = users.some((u) => u.role === 'admin');
  if (!hasAdmin) {
    const email = (process.env.DEFAULT_ADMIN_EMAIL || 'admin@portal.local').trim().toLowerCase();
    const password = process.env.DEFAULT_ADMIN_PASSWORD || 'Admin@12345';
    const fullName = process.env.DEFAULT_ADMIN_NAME || 'مدير النظام';
    const password_hash = await bcrypt.hash(password, 10);

    await store.createUser({
      full_name: fullName,
      email,
      phone: '',
      department_note: 'الإدارة العامة',
      password_hash,
      role: 'admin',
      status: 'approved',
      group_ids: []
    });
    console.log(`[Auth] Default Admin account created: ${email}`);
  }
}

function getStore() {
  if (!storeInstance) {
    throw new Error('Database not initialized yet. Call initDatabase() first.');
  }
  return storeInstance;
}

function getFirebaseStatus() {
  return { ...firebaseStatus };
}

module.exports = {
  initDatabase,
  getStore,
  getFirebaseStatus
};
