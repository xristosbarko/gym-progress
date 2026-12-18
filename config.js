// Public OAuth Client ID (Google Cloud → Google Auth Platform → Clients, type "Web application").
// This is NOT a secret: on its own it grants access to nothing. Each user signs in with their own
// Google account, and their data stays in the app's hidden folder in their own Drive.
// Leave it empty to run the app locally only (no sync).
window.GP_CONFIG = {
  GOOGLE_CLIENT_ID: '956657144248-ch9josjbranhq0jfe7lv25kckp7gfcc2.apps.googleusercontent.com'
};
