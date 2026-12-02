# بوابة التبليغات والكتب الرسمية (Firebase + Vercel)

منصة تبليغات رسمية خاصة بعزل تام بين المشتركين (لا يعلم أي مشترك بوجود أو بيانات مشترك آخر — الأدمن فقط يعرفهم)، مع إمكانية رفع وتنزيل الكتب الرسمية وإرسال إشعارات بريدية فردية لكل مشترك.

---

## خطوات النشر السحابي الكامل: Firebase ← GitHub ← Vercel (مجاني 100%)

### الخطوة 1: تجهيز قاعدة بيانات Firebase
1. افتح [Firebase Console](https://console.firebase.google.com/) وأنشئ مشروعاً جديداً.
2. من القائمة الجانبية اختر **Build ← Firestore Database** ← **Create database** ← **Start in production mode**.
3. افتح تبويب **Rules** في Firestore، والصق محتوى ملف `firestore.rules` ثم اضغط **Publish**.
4. اذهب إلى **⚙️ Project Settings ← Service Accounts** ثم اضغط **Generate new private key** لتحميل ملف JSON (لا ترفعه إلى GitHub أبداً!).
5. افتح ملف JSON الذي نزلته وستجد فيه 3 قيم ستحتاجها في Vercel:
   - `project_id`
   - `client_email`
   - `private_key`

> **ملاحظة مهمة:** يعمل المشروع مجاناً على خطة **Firebase Spark** بدون بطاقة ائتمان — يتم حفظ التبليغات والمشتركين وملفات الكتب الرسمية مباشرة داخل Cloud Firestore بأمان تام. (وإذا أردت لاحقاً ربط Firebase Storage يكفي إضافة متغير `FIREBASE_STORAGE_BUCKET`).

---

### الخطوة 2: رفع المشروع إلى GitHub
1. أنشئ مستودعاً جديداً (Repository) في حسابك على [GitHub](https://github.com/new) (يُفضل جعله **Private**).
2. من داخل مجلد المشروع نفّذ الأوامر التالية في PowerShell أو Terminal (استبدل الرابط برابط مستودعك):
   ```bash
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO_NAME.git
   git push -u origin main
   ```

> ملف `.gitignore` جاهز مسبقاً لمنع رفع `serviceAccountKey.json` أو `.env` أو `node_modules` إلى GitHub.

---

### الخطوة 3: النشر على Vercel وربطه بـ Firebase
1. ادخل إلى [Vercel](https://vercel.com/) بحساب GitHub واضغط **Add New… ← Project**.
2. اختر المستودع الذي رفعته للتو ثم اضغط **Import**.
3. قبل الضغط على Deploy، افتح قسم **Environment Variables** وأضف المتغيرات التالية:

| اسم المتغير | القيمة |
|---|---|
| `FIREBASE_PROJECT_ID` | قيمة `project_id` من ملف مفتاح Firebase |
| `FIREBASE_CLIENT_EMAIL` | قيمة `client_email` من ملف مفتاح Firebase |
| `FIREBASE_PRIVATE_KEY` | قيمة `private_key` كاملة من ملف مفتاح Firebase (من `-----BEGIN PRIVATE KEY-----` إلى `-----END PRIVATE KEY-----`) |
| `SESSION_SECRET` | أي نص عشوائي طويل لحماية الجلسات (مثال: `MySuperSecretPortalKey2026!@#`) |
| `DEFAULT_ADMIN_EMAIL` | البريد الذي تريده لحساب الأدمن (مثال: `admin@yourdomain.com`) |
| `DEFAULT_ADMIN_PASSWORD` | كلمة مرور قوية لحساب الأدمن |
| `DEFAULT_ADMIN_NAME` | `مدير النظام` |

4. اضغط **Deploy** وانتظر أقل من دقيقة حتى يصبح موقعك متاحاً على رابط `https://your-project.vercel.app`!
5. بعد الحصول على رابط Vercel، أضفه في متغير البيئة `SITE_URL` (أو مباشرة من لوحة تحكم الأدمن ← **⚙️ Firebase والبريد**) ثم فعّل إعدادات بريد Gmail/SMTP لإرسال إشعارات التبليغات الفردية لكل مشترك.

---

## التشغيل المحلي للتجربة
```bash
npm install
npm start
```
ثم افتح `http://localhost:3000`.
