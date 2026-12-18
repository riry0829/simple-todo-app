// Google Drive 自動同期
// データはあなたの Drive の「アプリ専用の隠しフォルダ(appDataFolder)」に
// todos.json として保存される。Drive の通常のファイル一覧には現れない。
(function () {
  const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
  const FILE_NAME = "todos.json";
  const AUTO_KEY = "simple-todo-drive-auto"; // この端末で同期を有効にしたか
  const PENDING_KEY = "simple-todo-drive-pending"; // 未送信のローカル変更があるか
  const TOKEN_KEY = "simple-todo-drive-token"; // アクセス権（約1時間有効）を開き直しても使えるよう保存
  const HINT_KEY = "simple-todo-drive-hint"; // 自動取り直しで使うアカウント（メールアドレス）
  const SILENT_AT_KEY = "simple-todo-drive-silent-at"; // 自動取り直しを最後に試した時刻
  const STATE_KEY = "simple-todo-oauth-state"; // リダイレクトのなりすまし対策（sessionStorage）

  const POLL_MS = 60 * 1000; // 定期的に相手端末の変更を取りに行く間隔
  const MIN_INTERVAL_MS = 5000; // 連続同期の最短間隔（イベントの重複発火よけ）
  const SILENT_REDIRECT_GAP_MS = 10 * 60 * 1000; // 自動取り直しの最短間隔（失敗時のループ防止）
  const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 削除記録の保持期間

  let tokenClient = null;
  let accessToken = null;
  let tokenExpiry = 0;
  let enabled = localStorage.getItem(AUTO_KEY) === "1"; // 同期を使う設定
  let needsLogin = false; // 有効なアクセス権がなく、手動ログインが要る状態
  let lastSyncAt = 0;
  let busy = false;
  let rerun = false; // 同期中に来た変更を取りこぼさないためのフラグ
  let debounceTimer = null;
  let pollTimer = null;
  // 進行中のトークン取得の resolve/reject（成功・失敗どちらでも必ず解決させる）
  let authResolve = null;
  let authReject = null;

  function settleAuth(ok, value) {
    const resolve = authResolve;
    const reject = authReject;
    authResolve = null;
    authReject = null;
    if (ok && resolve) resolve(value);
    if (!ok && reject) reject(value);
  }

  const els = {};

  // Google から戻ってきたとき、URL の # 以降にアクセス権が付いてくる。
  // ほかの処理より先に取り出して、URL からはすぐ消す（履歴や共有に残さない）
  const redirectResult = consumeRedirectResult();

  function consumeRedirectResult() {
    if (!location.hash || location.hash.length < 2) return null;
    const p = new URLSearchParams(location.hash.slice(1));
    if (!p.has("access_token") && !p.has("error")) return null;
    history.replaceState(null, "", location.pathname + location.search);
    const expected = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);
    if (!expected || p.get("state") !== expected) return { error: "state_mismatch" };
    if (p.get("error")) return { error: p.get("error") };
    return {
      token: p.get("access_token"),
      expiresIn: Number(p.get("expires_in")) || 3600,
    };
  }

  function saveToken(token, expiresInSec) {
    accessToken = token;
    tokenExpiry = Date.now() + expiresInSec * 1000;
    localStorage.setItem(
      TOKEN_KEY,
      JSON.stringify({ token: accessToken, expiry: tokenExpiry })
    );
  }

  function loadStoredToken() {
    try {
      const raw = JSON.parse(localStorage.getItem(TOKEN_KEY));
      if (raw && raw.token && raw.expiry > Date.now()) {
        accessToken = raw.token;
        tokenExpiry = raw.expiry;
      }
    } catch {
      /* 壊れていたら使わない */
    }
  }

  function clearToken() {
    accessToken = null;
    tokenExpiry = 0;
    localStorage.removeItem(TOKEN_KEY);
  }

  function hasValidToken() {
    return !!accessToken && Date.now() < tokenExpiry - 60000;
  }

  // 入力の途中なら、画面ごと移動する自動取り直しはしない（書きかけが消えるため）
  function isEditing() {
    const input = document.getElementById("todo-input");
    const panel = document.getElementById("folder-panel");
    return (
      (input && input.value.trim() !== "") ||
      (panel && !panel.classList.contains("hidden"))
    );
  }

  function canSilentRedirect() {
    if (window.GOOGLE_SILENT_REDIRECT !== true) return false;
    if (!navigator.onLine || document.visibilityState !== "visible") return false;
    if (isEditing()) return false;
    const last = Number(localStorage.getItem(SILENT_AT_KEY) || 0);
    return Date.now() - last > SILENT_REDIRECT_GAP_MS;
  }

  // 期限切れのアクセス権を、画面を出さずに取り直す。
  // ポップアップはタップなしだとブラウザにブロックされるので、
  // ページごと Google へ移動し、すぐ戻ってくる方式（prompt=none）を使う。
  function startSilentRedirect() {
    const buf = new Uint8Array(16);
    crypto.getRandomValues(buf);
    const state = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
    sessionStorage.setItem(STATE_KEY, state);
    localStorage.setItem(SILENT_AT_KEY, String(Date.now()));

    const params = new URLSearchParams({
      client_id: window.GOOGLE_CLIENT_ID,
      redirect_uri: new URL(".", location.href).href,
      response_type: "token",
      scope: SCOPE,
      prompt: "none",
      include_granted_scopes: "true",
      state,
    });
    const hint = localStorage.getItem(HINT_KEY);
    if (hint) params.set("login_hint", hint);

    setStatus("ログイン情報を更新中…");
    location.replace("https://accounts.google.com/o/oauth2/v2/auth?" + params);
  }

  // 複数の Google アカウントにログインしている端末でも自動取り直しが
  // 正しいアカウントを選べるよう、接続したアカウントを覚えておく
  async function rememberAccount(token) {
    if (localStorage.getItem(HINT_KEY)) return;
    try {
      const res = await api(
        "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
        {},
        token
      );
      const data = await res.json();
      if (data.user && data.user.emailAddress) {
        localStorage.setItem(HINT_KEY, data.user.emailAddress);
      }
    } catch (e) {
      console.warn("account hint unavailable", e);
    }
  }

  function markNeedsLogin() {
    needsLogin = true;
    setStatus(
      isPending()
        ? "🔑 再ログインが必要です（未送信の変更は保持）"
        : "🔑 再ログインが必要です（タップ）"
    );
    updateButtons();
  }

  function isPending() {
    return localStorage.getItem(PENDING_KEY) === "1";
  }

  function setPending(v) {
    if (v) localStorage.setItem(PENDING_KEY, "1");
    else localStorage.removeItem(PENDING_KEY);
  }

  function setStatus(text) {
    if (els.status) els.status.textContent = text;
  }

  function updateButtons() {
    if (!els.connect) return;
    // 未設定の端末と、再ログインが必要な端末では接続ボタンを出す
    const showConnect = !enabled || needsLogin;
    els.connect.textContent = needsLogin
      ? "🔑 再ログイン"
      : "🔗 Google Drive と同期";
    els.connect.classList.toggle("hidden", !showConnect);
    els.now.classList.toggle("hidden", !enabled);
    els.disconnect.classList.toggle("hidden", !enabled);
  }

  function waitForGoogle() {
    return new Promise((resolve, reject) => {
      let tries = 0;
      const iv = setInterval(() => {
        if (window.google && google.accounts && google.accounts.oauth2) {
          clearInterval(iv);
          resolve();
        } else if (++tries > 100) {
          clearInterval(iv);
          reject(new Error("gsi-timeout"));
        }
      }, 100);
    });
  }

  async function init() {
    els.connect = document.getElementById("sync-connect");
    els.now = document.getElementById("sync-now");
    els.disconnect = document.getElementById("sync-disconnect");
    els.status = document.getElementById("sync-status");

    els.connect.addEventListener("click", () => sync(true));
    els.now.addEventListener("click", () => sync(true));
    els.disconnect.addEventListener("click", disconnect);

    if (!window.GOOGLE_CLIENT_ID) {
      setStatus("同期は未設定（config.js に ID を入力）");
      els.connect.disabled = true;
      return;
    }

    loadStoredToken();
    if (redirectResult && redirectResult.token) {
      saveToken(redirectResult.token, redirectResult.expiresIn);
    } else if (redirectResult && redirectResult.error) {
      // 自動取り直しに失敗（Google のログインが切れている等）。手動ログインを待つ
      console.warn("silent re-auth failed:", redirectResult.error);
      needsLogin = true;
    }

    updateButtons();
    setStatus(enabled ? "同期の準備中…" : "未接続");

    registerTriggers();

    // 以前接続していた端末なら、起動時に自動で同期する
    if (enabled) sync(false, { allowRedirect: !needsLogin });

    // Google のログイン部品は「再ログイン」ボタン用。読み込みは同期と並行で行う
    try {
      await waitForGoogle();
    } catch {
      if (!hasValidToken()) setStatus("Google の読み込みに失敗（オフライン？）");
      return;
    }

    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: window.GOOGLE_CLIENT_ID,
      scope: SCOPE,
      callback: (resp) => {
        if (resp && resp.error) {
          settleAuth(false, resp);
          return;
        }
        saveToken(resp.access_token, resp.expires_in || 3600);
        settleAuth(true, accessToken);
      },
      // ポップアップが閉じられた/ブロックされた等はこちらに来る
      error_callback: (err) => {
        settleAuth(false, err || { type: "popup_error" });
      },
    });

  }

  // 相手端末の変更を取りに行くきっかけ。
  // 「自分が編集したとき」だけだと片方向にしか流れないので、
  // 画面に戻ったとき・オンライン復帰時・一定時間ごとにも引きに行く。
  function registerTriggers() {
    // 画面に戻ってきた瞬間は操作の途中ではないので、自動取り直し（画面移動）を許可する
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") sync(false, { allowRedirect: true });
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) sync(false, { allowRedirect: true });
    });
    window.addEventListener("focus", () => sync(false));
    window.addEventListener("online", () => sync(false));

    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      // 非表示のタブ／バックグラウンドのアプリでは通信しない
      if (document.visibilityState === "visible") sync(false);
    }, POLL_MS);
  }

  function getToken(interactive) {
    return new Promise((resolve, reject) => {
      if (hasValidToken()) return resolve(accessToken);
      if (!interactive) return reject({ type: "no_token" });
      if (!tokenClient) return reject(new Error("Google の読み込み待ち"));

      // 万一どのコールバックも呼ばれなくても固まらないよう保険のタイムアウト
      const watchdog = setTimeout(
        () => settleAuth(false, { type: "timeout" }),
        90000
      );

      authResolve = (token) => {
        clearTimeout(watchdog);
        resolve(token);
      };
      authReject = (err) => {
        clearTimeout(watchdog);
        reject(err);
      };

      try {
        // タップ直後なのでポップアップは開ける。同意済みなら一瞬で閉じる
        const hint = localStorage.getItem(HINT_KEY);
        tokenClient.requestAccessToken(hint ? { prompt: "", hint } : { prompt: "" });
      } catch (e) {
        settleAuth(false, e);
      }
    });
  }

  async function api(url, opts, token) {
    const res = await fetch(url, {
      ...opts,
      headers: { Authorization: "Bearer " + token, ...(opts && opts.headers) },
    });
    if (!res.ok) {
      let msg = "";
      try {
        const body = await res.json();
        msg = (body.error && (body.error.message || body.error.status)) || "";
      } catch {
        /* noop */
      }
      const err = new Error("Drive " + res.status + (msg ? " " + msg : ""));
      err.status = res.status;
      throw err;
    }
    return res;
  }

  // 同名ファイルは複数存在しうる（両端末が同時に初回接続した場合など）。
  // すべて拾って作成順に並べ、いちばん古いものを正とする。
  async function findFiles(token) {
    const url =
      "https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=" +
      encodeURIComponent("name='" + FILE_NAME + "' and trashed=false") +
      "&orderBy=createdTime&fields=files(id,createdTime)";
    const res = await api(url, {}, token);
    const data = await res.json();
    return (data.files || []).map((f) => f.id);
  }

  async function download(token, id) {
    const res = await api(
      "https://www.googleapis.com/drive/v3/files/" + id + "?alt=media",
      {},
      token
    );
    return res.json();
  }

  async function deleteFile(token, id) {
    await api(
      "https://www.googleapis.com/drive/v3/files/" + id,
      { method: "DELETE" },
      token
    );
  }

  async function upload(token, id, content) {
    const body = JSON.stringify(content);
    if (id) {
      await api(
        "https://www.googleapis.com/upload/drive/v3/files/" + id + "?uploadType=media",
        { method: "PATCH", headers: { "Content-Type": "application/json" }, body },
        token
      );
      return id;
    }
    const boundary = "todoboundary" + Date.now();
    const metadata = { name: FILE_NAME, parents: ["appDataFolder"] };
    const multipart =
      "--" + boundary + "\r\n" +
      "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
      JSON.stringify(metadata) + "\r\n" +
      "--" + boundary + "\r\n" +
      "Content-Type: application/json\r\n\r\n" +
      body + "\r\n" +
      "--" + boundary + "--";
    const res = await api(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
      {
        method: "POST",
        headers: { "Content-Type": "multipart/related; boundary=" + boundary },
        body: multipart,
      },
      token
    );
    const data = await res.json();
    return data.id;
  }

  // 古すぎる削除記録は捨てる（際限なく溜まるのを防ぐ）
  function pruneTombstones(tombstones) {
    const cutoff = Date.now() - TOMBSTONE_TTL_MS;
    const out = {};
    for (const [id, t] of Object.entries(tombstones)) {
      if (t > cutoff) out[id] = t;
    }
    return out;
  }

  // 2つのリストを id 単位でマージ（更新が新しい方を採用、削除も反映）
  function mergeList(listA, listB, tombstones) {
    const byId = new Map();
    for (const t of [...(listA || []), ...(listB || [])]) {
      if (!t || !t.id) continue;
      const ex = byId.get(t.id);
      if (!ex || (t.updatedAt || 0) > (ex.updatedAt || 0)) byId.set(t.id, t);
    }
    const out = [];
    for (const t of byId.values()) {
      const del = tombstones[t.id];
      if (del && del >= (t.updatedAt || 0)) continue; // 更新後に削除されたものは除外
      out.push(t);
    }
    return out;
  }

  // ローカルとリモートをマージする。タスクとフォルダは同じ tombstones を共有する
  function mergeDocs(a, b) {
    const tombstones = { ...(a.tombstones || {}) };
    for (const [id, t] of Object.entries(b.tombstones || {})) {
      if (!tombstones[id] || t > tombstones[id]) tombstones[id] = t;
    }
    const todos = mergeList(a.todos, b.todos, tombstones);
    const folders = mergeList(a.folders, b.folders, tombstones);

    // 消えたフォルダを指すタスクは、フォルダなしに戻して救済する
    const ids = new Set(folders.map((f) => f.id));
    for (const t of todos) {
      if (t.folderId && !ids.has(t.folderId)) t.folderId = null;
    }

    return { todos, folders, tombstones: pruneTombstones(tombstones) };
  }

  function nowLabel() {
    return new Date().toLocaleTimeString("ja-JP", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function sync(interactive, opts) {
    const allowRedirect = !!(opts && opts.allowRedirect);
    if (busy) {
      rerun = true;
      return;
    }
    if (!interactive) {
      if (!enabled) return;
      if (!navigator.onLine) {
        setStatus("📴 オフライン（未送信の変更は保持）");
        return;
      }
      if (!hasValidToken()) {
        // アクセス権が切れている。開き直し／画面に戻った直後なら自動で取り直す
        if (allowRedirect && canSilentRedirect()) {
          startSilentRedirect();
        } else {
          markNeedsLogin();
        }
        return;
      }
      // 未送信の変更がなければ、短時間の重複発火は無視する
      if (Date.now() - lastSyncAt < MIN_INTERVAL_MS && !isPending()) return;
    }

    busy = true;
    try {
      let token;
      try {
        setStatus(interactive ? "ログイン中…" : "同期中…");
        token = await getToken(interactive);
        needsLogin = false;
      } catch (e) {
        // 認可が取れない ＝ 通信の失敗ではなくログインの問題として扱う
        console.warn("auth error", e);
        needsLogin = true;
        setStatus(
          interactive
            ? "⚠️ ログインできませんでした"
            : "🔑 再ログインが必要です（タップ）"
        );
        return;
      }
      rememberAccount(token);

      setStatus("同期中…");
      const ids = await findFiles(token);

      let remote = { todos: [], folders: [], tombstones: {} };
      for (const id of ids) {
        try {
          remote = mergeDocs(remote, await download(token, id));
        } catch (e) {
          console.warn("skip file", id, e); // 空・壊れたファイルは無視
        }
      }

      const merged = mergeDocs(window.TodoApp.getState(), remote);
      window.TodoApp.setState(merged);

      const primary = ids[0] || null;
      await upload(token, primary, merged);
      // 重複してできたファイルは正のファイルに統合したうえで削除する
      for (const id of ids.slice(1)) {
        try {
          await deleteFile(token, id);
        } catch (e) {
          console.warn("duplicate cleanup failed", id, e);
        }
      }

      enabled = true;
      localStorage.setItem(AUTO_KEY, "1");
      setPending(false);
      setStatus("✅ 同期済み " + nowLabel());
    } catch (e) {
      console.warn("sync error", e);
      if (e && (e.status === 401 || e.status === 403)) {
        // トークンが失効している。次回は取り直す
        clearToken();
        markNeedsLogin();
      } else {
        const detail =
          (e && (e.message || e.error || e.type || e.error_description)) || "不明";
        setStatus("⚠️ 同期に失敗: " + detail + "（変更は保持）");
      }
    } finally {
      busy = false;
      // 成功・失敗にかかわらず記録し、イベントの重複発火で連打するのを防ぐ
      lastSyncAt = Date.now();
      updateButtons();
      if (rerun) {
        rerun = false;
        setTimeout(() => sync(false), 300);
      }
    }
  }

  function scheduleSync() {
    // 送信できたかに関わらず「未送信の変更あり」を必ず記録しておく。
    // これでログイン切れ・オフラインをまたいでも取りこぼさない。
    setPending(true);
    if (!enabled) return;
    if (!busy) setStatus("⏳ 未送信の変更あり");
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => sync(false), 1200);
  }

  function disconnect() {
    if (accessToken && window.google) {
      try {
        google.accounts.oauth2.revoke(accessToken, () => {});
      } catch {
        /* noop */
      }
    }
    clearToken();
    enabled = false;
    needsLogin = false;
    localStorage.removeItem(AUTO_KEY);
    localStorage.removeItem(HINT_KEY);
    localStorage.removeItem(SILENT_AT_KEY);
    updateButtons();
    setStatus("切断しました");
  }

  window.DriveSync = { scheduleSync, sync };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
