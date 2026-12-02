const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { FirestoreStore } = require('./firestoreStore');
const { FirestoreRestStore } = require('./firestoreRestStore');
const { LocalStore } = require('./localStore');

let storeInstance = null;
let firestoreInstance = null;
let firebaseBucket = null;
let initPromise = null;
let firebaseStatus = {
  mode: 'uninitialized',
  projectId: null,
  storageBucket: null,
  storageMode: 'local_private',
  isVercel: Boolean(process.env.VERCEL),
  message: ''
};

function loadFirebaseServiceAccount() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    try {
      const decoded = Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64.trim(), 'base64').toString('utf8');
      const parsed = JSON.parse(decoded);
      return { serviceAccount: parsed, source: 'FIREBASE_SERVICE_ACCOUNT_BASE64' };
    } catch (err) {
      throw new Error(`متغير FIREBASE_SERVICE_ACCOUNT_BASE64 غير صالح: ${err.message}`);
    }
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (parsed.private_key) {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      return { serviceAccount: parsed, source: 'FIREBASE_SERVICE_ACCOUNT_JSON' };
    } catch (err) {
      throw new Error(`متغير FIREBASE_SERVICE_ACCOUNT_JSON غير صالح: ${err.message}`);
    }
  }

  if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    return {
      serviceAccount: {
        project_id: process.env.FIREBASE_PROJECT_ID.trim(),
        client_email: process.env.FIREBASE_CLIENT_EMAIL.trim(),
        private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      },
      source: 'FIREBASE_ENV_VARS'
    };
  }

  const configuredPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json';
  const resolvedPath = path.isAbsolute(configuredPath)
    ? configuredPath
    : path.resolve(process.cwd(), configuredPath);

  if (fs.existsSync(resolvedPath)) {
    const raw = fs.readFileSync(resolvedPath, 'utf8');
    const parsed = JSON.parse(raw);
    return { serviceAccount: parsed, source: path.basename(resolvedPath) };
  }

  return null;
}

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
  const saCred = loadFirebaseServiceAccount();
  const restConfig = loadFirebaseRestAuthConfig();

  if (saCred) {
    const admin = require('firebase-admin');
    const { serviceAccount, source } = saCred;
    const projectId = serviceAccount.project_id || process.env.FIREBASE_PROJECT_ID;
    const storageBucket = (process.env.FIREBASE_STORAGE_BUCKET || '').trim() || undefined;

    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        ...(storageBucket ? { storageBucket } : {})
      });
    }

    firestoreInstance = admin.firestore();
    try {
      firestoreInstance.settings({ ignoreUndefinedProperties: true });
    } catch {
      // ignore on warm serverless reuse
    }

    if (storageBucket) {
      firebaseBucket = admin.storage().bucket(storageBucket);
    }

    storeInstance = new FirestoreStore(firestoreInstance, projectId);
    firebaseStatus = {
      mode: 'firebase',
      projectId,
      storageBucket: storageBucket || null,
      storageMode: storageBucket ? 'firebase_storage' : 'firestore_blob',
      source,
      isVercel: Boolean(process.env.VERCEL),
      message: storageBucket
        ? `متصل بـ Firebase Cloud Firestore + Firebase Storage (المشروع: ${projectId})`
        : `متصل بـ Firebase Cloud Firestore (المشروع: ${projectId}) — يتم حفظ الكتب الرسمية بأمان داخل Firestore.`
    };
    console.log(`[Firebase] Connected via Admin SDK (Project: ${projectId}, Source: ${source})`);
  } else if (restConfig) {
    storeInstance = new FirestoreRestStore(restConfig);
    firebaseStatus = {
      mode: 'firebase',
      projectId: restConfig.projectId,
      storageBucket: null,
      storageMode: 'firestore_rest_blob',
      source: 'FIREBASE_AUTH_REST',
      isVercel: Boolean(process.env.VERCEL),
      message: `متصل بـ Firebase Cloud Firestore (المشروع: ${restConfig.projectId}) عبر مصادقة الخادم الآمنة — بدون الحاجة لمفتاح JSON.`
    };
    console.log(`[Firebase] Connected via Key-Free Firestore REST Auth (Project: ${restConfig.projectId})`);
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
      isVercel: false,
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

function getFirestoreDb() {
  return firestoreInstance;
}

function getFirebaseBucket() {
  return firebaseBucket;
}

function getFirebaseStatus() {
  return { ...firebaseStatus };
}

module.exports = {
  initDatabase,
  getStore,
  getFirestoreDb,
  getFirebaseBucket,
  getFirebaseStatus
};
