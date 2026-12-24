const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 70 * 1024 * 1024,
  pingTimeout: 60000,
  pingInterval: 25000
});

app.use(express.static('public'));

const DATA_FILE = path.join(__dirname, 'messages.json');
const MAX_HISTORY = 100;
const CLASS_PASSWORD = '4D2026';

const defaultRooms = { 'Общий': [], 'Домашка': [], 'Флуд': [] };
let rooms = { ...defaultRooms };
let onlineUsers = new Map();
let usersDB = new Map();
let privateMessages = new Map();

function loadData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      for (const k of Object.keys(parsed)) {
        if (k === '__users' || k === '__private') continue;
        if (!rooms[k]) rooms[k] = [];
        rooms[k] = parsed[k] || [];
      }
      if (parsed.__users) usersDB = new Map(Object.entries(parsed.__users));
      if (parsed.__private) privateMessages = new Map(Object.entries(parsed.__private));
      console.log('Данные загружены');
    } else {
      saveData();
    }
  } catch (e) {
    console.error('Ошибка чтения:', e.message);
    rooms = { ...defaultRooms };
  }
}

function saveData() {
  try {
    const out = {
      ...rooms,
      __users: Object.fromEntries(usersDB),
      __private: Object.fromEntries(privateMessages)
    };
    fs.writeFileSync(DATA_FILE, JSON.stringify(out, null, 2));
  } catch (e) {
    console.error('Ошибка записи:', e.message);
  }
}

loadData();

function broadcastOnline(room) {
  const names = [];
  onlineUsers.forEach(u => { if (u.room === room) names.push(u.name); });
  io.to(room).emit('online', [...new Set(names)]);
}

io.on('connection', (socket) => {
  socket.on('join', ({ name, room, password }) => {
    if (!name || !room) return;
    if (password !== CLASS_PASSWORD) {
      socket.emit('authError', 'Неверный пароль класса');
      return;
    }
    if (!rooms[room]) rooms[room] = [];
    socket.username = name;
    socket.room = room;
    onlineUsers.set(socket.id, { name, room });
    socket.join(room);
    socket.emit('history', rooms[room].slice(-MAX_HISTORY));
    socket.to(room).emit('system', `${name} зашёл в чат`);
    broadcastOnline(room);
  });

  socket.on('message', (msg) => {
    if (!socket.room || !socket.username || !msg) return;
    if (msg.type === 'text' && (!msg.text || !msg.text.trim())) return;

    const out = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      name: socket.username,
      type: msg.type || 'text',
      text: (msg.text || '').trim().slice(0, 2000),
      data: msg.data || null,
      replyTo: msg.replyTo || null,
      time: Date.now(),
      reactions: {}
    };
    rooms[socket.room].push(out);
    if (rooms[socket.room].length > MAX_HISTORY) rooms[socket.room].shift();
    saveData();
    io.to(socket.room).emit('message', out);
  });

  socket.on('privateMessage', ({ to, text }) => {
    if (!socket.username || !to || !text) return;
    const key = [socket.username, to].sort().join('|');
    if (!privateMessages.has(key)) privateMessages.set(key, []);
    const arr = privateMessages.get(key);
    const out = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      name: socket.username,
      to,
      text: text.trim().slice(0, 2000),
      time: Date.now()
    };
    arr.push(out);
    if (arr.length > 100) arr.shift();
    saveData();
    io.to([...onlineUsers.entries()]
      .filter(([_, u]) => u.name === to || u.name === socket.username)
      .map(([id]) => id))
      .emit('privateMessage', out);
  });

  socket.on('getPrivateHistory', ({ with: other }) => {
    const key = [socket.username, other].sort().join('|');
    socket.emit('privateHistory', {
      with: other,
      messages: (privateMessages.get(key) || []).slice(-100)
    });
  });

  socket.on('typing', (isTyping) => {
    if (socket.room && socket.username) {
      socket.to(socket.room).emit('typing', { name: socket.username, isTyping });
    }
  });

  socket.on('switchRoom', (room) => {
    if (!room) return;
    if (!rooms[room]) rooms[room] = [];
    const old = socket.room;
    if (old) {
      socket.leave(old);
      socket.to(old).emit('system', `${socket.username} вышел`);
      onlineUsers.delete(socket.id);
      broadcastOnline(old);
    }
    socket.room = room;
    onlineUsers.set(socket.id, { name: socket.username, room });
    socket.join(room);
    socket.emit('history', rooms[room].slice(-MAX_HISTORY));
    socket.to(room).emit('system', `${socket.username} зашёл в чат`);
    broadcastOnline(room);
  });

  socket.on('react', ({ msgId, emoji }) => {
    if (!socket.room) return;
    const msg = rooms[socket.room].find(m => m.id === msgId);
    if (!msg) return;
    if (!msg.reactions) msg.reactions = {};
    if (!msg.reactions[emoji]) msg.reactions[emoji] = [];
    const idx = msg.reactions[emoji].indexOf(socket.username);
    if (idx >= 0) msg.reactions[emoji].splice(idx, 1);
    else msg.reactions[emoji].push(socket.username);
    if (msg.reactions[emoji].length === 0) delete msg.reactions[emoji];
    saveData();
    io.to(socket.room).emit('messageUpdate', msg);
  });

  socket.on('delete', () => {});
  socket.on('setAvatar', ({ name, avatar }) => {
    if (usersDB.has(name)) usersDB.get(name).avatar = avatar;
    else usersDB.set(name, { avatar });
    saveData();
    io.emit('avatarUpdate', { name, avatar });
  });

  socket.on('startCall', () => {
    if (socket.room) {
      io.to(socket.room).emit('system', `📞 ${socket.username} начал голосовой созвон!`);
    }
  });

  socket.on('disconnect', () => {
    const room = socket.room;
    const name = socket.username;
    onlineUsers.delete(socket.id);
    if (room && name) {
      socket.to(room).emit('system', `${name} вышел`);
      broadcastOnline(room);
    }
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log('ЧАТ 3.0 ЗАПУЩЕН НА ПОРТУ ' + PORT);
});
