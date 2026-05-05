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

// YouTube検索API
app.get('/api/search', async (req, res) => {
  const { query, minDuration, maxDuration } = req.query;
  try {
    const searchRes = await axios.get('https://www.googleapis.com/youtube/v3/search', {
      params: {
        part: 'snippet',
        q: query + ' 公式',
        type: 'video',
        videoCategoryId: '10',
        maxResults: 20,
        key: YOUTUBE_API_KEY,
      }
    });

    const videoIds = searchRes.data.items.map(i => i.id.videoId).join(',');

    const detailRes = await axios.get('https://www.googleapis.com/youtube/v3/videos', {
      params: {
        part: 'contentDetails,snippet',
        id: videoIds,
        key: YOUTUBE_API_KEY,
      }
    });

    const filtered = detailRes.data.items.filter(v => {
      const dur = v.contentDetails.duration;
      const match = dur.match(/PT(?:(\d+)M)?(?:(\d+)S)?/);
      if (!match) return false;
      const minutes = parseInt(match[1] || 0);
      const seconds = parseInt(match[2] || 0);
      const totalSec = minutes * 60 + seconds;
      return totalSec >= minDuration * 60 && totalSec <= maxDuration * 60;
    }).map(v => {
      const dur = v.contentDetails.duration;
      const match = dur.match(/PT(?:(\d+)M)?(?:(\d+)S)?/);
      const minutes = parseInt(match[1] || 0);
      const seconds = parseInt(match[2] || 0);
      return {
        id: v.id,
        title: v.snippet.title,
        artist: v.snippet.channelTitle,
        duration: `${minutes}:${String(seconds).padStart(2, '0')}`,
        year: v.snippet.publishedAt.substring(0, 4),
        thumbnail: v.snippet.thumbnails.default.url,
      };
    });

    res.json(filtered);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: err.message });
  }
});

// YouTubeプレイリスト作成API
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