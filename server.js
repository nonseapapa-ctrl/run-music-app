require('dotenv').config();
const express = require('express');
const axios = require('axios');
const path = require('path');
const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const session = require('express-session');

const app = express();
const PORT = process.env.PORT || 3000;
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY;

// セッション設定
app.use(session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false
}));

// Passport設定
app.use(passport.initialize());
app.use(passport.session());

passport.use(new GoogleStrategy({
  clientID: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  callbackURL: process.env.CALLBACK_URL || 'http://localhost:3000/auth/google/callback'
}, (accessToken, refreshToken, profile, done) => {
  profile.accessToken = accessToken;
  return done(null, profile);
}));

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

app.use(express.static(path.join(__dirname)));
app.use(express.json());

// Googleログイン
app.get('/auth/google', passport.authenticate('google', {
  scope: ['profile', 'email', 'https://www.googleapis.com/auth/youtube']
}));

// コールバック
app.get('/auth/google/callback',
  passport.authenticate('google', { failureRedirect: '/' }),
  (req, res) => res.redirect('/')
);

// ログアウト
app.get('/auth/logout', (req, res) => {
  req.logout(() => res.redirect('/'));
});

// ログイン状態確認
app.get('/auth/status', (req, res) => {
  if (req.isAuthenticated()) {
    res.json({ loggedIn: true, name: req.user.displayName });
  } else {
    res.json({ loggedIn: false });
  }
});

// ──────────────────────────────────────────────
// 発表年を動画のタイトル・説明文から抽出するヘルパー関数
// ──────────────────────────────────────────────
function extractReleaseYear(text) {
  const patterns = [
    /©\s*(\d{4})/,                              // © 1998
    /\(C\)\s*(\d{4})/i,                         // (C) 1998
    /℗\s*(\d{4})/,                              // ℗ 1998（レコードマーク）
    /(\d{4})年(?:リリース|発売|発表|配信|収録)/, // 1998年リリース
    /リリース[:：]?\s*(\d{4})/i,                // リリース: 1998
    /発売[:：]?\s*(\d{4})/,                     // 発売: 1998
    /release(?:d)?\s*(?:in\s*)?[：:]?\s*(\d{4})/i, // released in 1998
    /(\d{4})年\d{1,2}月\d{1,2}日/,             // 1998年4月1日（リリース日表記）
  ];
  for (const pat of patterns) {
    const m = text.match(pat);
    if (m) {
      const y = parseInt(m[1]);
      if (y >= 1960 && y <= new Date().getFullYear()) return y;
    }
  }
  return null;
}

// ──────────────────────────────────────────────
// YouTube検索API（修正版）
// ──────────────────────────────────────────────
app.get('/api/search', async (req, res) => {
  const { query, minDuration, maxDuration, years } = req.query;

  // 年のリストをパース（例: "1998,1999,2000" → [1998, 1999, 2000]）
  const yearList = years
    ? years.split(',').map(Number).filter(y => y >= 1960 && y <= 2100)
    : [];

  try {
    // ── Step1: YouTube検索（候補を多めに取得）──
    const searchRes = await axios.get('https://www.googleapis.com/youtube/v3/search', {
      params: {
        part: 'snippet',
        q: query + ' 公式',
        type: 'video',
        videoCategoryId: '10', // 音楽カテゴリ
        maxResults: 50,        // 20→50に増やして候補を確保
        key: YOUTUBE_API_KEY,
      }
    });

    const videoIds = searchRes.data.items.map(i => i.id.videoId).join(',');

    // ── Step2: 詳細情報（尺・説明文）を取得 ──
    const detailRes = await axios.get('https://www.googleapis.com/youtube/v3/videos', {
      params: {
        part: 'contentDetails,snippet',
        id: videoIds,
        key: YOUTUBE_API_KEY,
      }
    });

    // ── Step3: フィルタリング ──
    const filtered = detailRes.data.items.filter(v => {

      // ① 尺フィルタ（既存）
      const dur = v.contentDetails.duration;
      const match = dur.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
      if (!match) return false;
      const hours   = parseInt(match[1] || 0);
      const minutes = parseInt(match[2] || 0);
      const seconds = parseInt(match[3] || 0);
      const totalSec = hours * 3600 + minutes * 60 + seconds;
      if (totalSec < minDuration * 60 || totalSec > maxDuration * 60) return false;

      // ② 年フィルタ（新規追加）
      if (yearList.length > 0) {
        const text = v.snippet.title + ' ' + v.snippet.description;
        const releaseYear = extractReleaseYear(text);
        // 発表年が取れた場合のみ照合（取れない場合は除外しない）
        if (releaseYear !== null && !yearList.includes(releaseYear)) return false;
      }

      return true;
    }).map(v => {

      // 尺の整形
      const dur = v.contentDetails.duration;
      const match = dur.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
      const hours   = parseInt(match[1] || 0);
      const minutes = parseInt(match[2] || 0) + hours * 60;
      const seconds = parseInt(match[3] || 0);

      // 発表年：説明文から取れればそちらを優先、なければアップロード年
      const text = v.snippet.title + ' ' + v.snippet.description;
      const releaseYear =
        extractReleaseYear(text) ||
        parseInt(v.snippet.publishedAt.substring(0, 4));

      return {
        id: v.id,
        title: v.snippet.title,
        artist: v.snippet.channelTitle,
        duration: `${minutes}:${String(seconds).padStart(2, '0')}`,
        year: releaseYear,
        thumbnail: v.snippet.thumbnails.default.url,
      };
    });

    res.json(filtered);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: err.message });
  }
});

// ──────────────────────────────────────────────
// YouTubeプレイリスト作成API（変更なし）
// ──────────────────────────────────────────────
app.post('/api/create-playlist', async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ error: 'ログインが必要です' });
  }

  const { title, videoIds } = req.body;
  const accessToken = req.user.accessToken;

  try {
    // プレイリスト作成
    const playlistRes = await axios.post(
      'https://www.googleapis.com/youtube/v3/playlists?part=snippet,status',
      {
        snippet: { title: title || 'ランニングプレイリスト', description: 'Run Music Appで作成' },
        status: { privacyStatus: 'private' }
      },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );

    const playlistId = playlistRes.data.id;

    // 曲を追加
    for (const videoId of videoIds) {
      await axios.post(
        'https://www.googleapis.com/youtube/v3/playlistItems?part=snippet',
        {
          snippet: {
            playlistId,
            resourceId: { kind: 'youtube#video', videoId }
          }
        },
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
    }

    res.json({ playlistId, url: `https://www.youtube.com/playlist?list=${playlistId}` });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`サーバー起動中 → http://localhost:${PORT}`);
});
