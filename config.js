// Google Drive 同期の設定
//
// 下の "" の中に、Google Cloud で発行した「OAuth クライアント ID」を貼り付けてください。
// 取得手順は README.md の「Google Drive 自動同期のセットアップ」を参照。
//
// 例:
//   window.GOOGLE_CLIENT_ID = "1234567890-abcdefg.apps.googleusercontent.com";
//
// 空のままだと同期機能は無効になり、ローカル保存のみで動作します。
window.GOOGLE_CLIENT_ID = "756285152087-c22pt7s1nnpvep30nsgs4tr9k1oq39o4.apps.googleusercontent.com";

// アクセス権（約1時間）が切れたとき、タップなしで自動的に取り直すか。
// Google Cloud Console の OAuth クライアントの「承認済みのリダイレクト URI」に
// このアプリの URL（例: https://riry0829.github.io/simple-todo-app/）を
// 登録してから true にしてください。未登録のまま true にすると、
// Google のエラー画面（redirect_uri_mismatch）で止まります。
window.GOOGLE_SILENT_REDIRECT = false;
