const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);

// Лимит 70 МБ на сокет (чтобы 67 МБ файл проходил с запасом)
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 70 * 1024 * 1024,
  pingTimeout: 60000,
  pingInterval: 25000
});

app.use(express.static('public'));

const DATA_FILE = path.join(__dirname, 'messages.json');
const MAX_FILE_SIZE = 67 * 1024 * 1024; // 67 МБ
const MAX_HISTORY = 60;

const defaultRooms = {
  'Общий': [],
  'Домашка': [],
  'Флуд': []
};

let rooms = { ...defaultRooms };
let onlineUsers = new Map();

function loadRooms() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      for (const key of Object.keys(parsed)) {
        if (!rooms[key]) rooms[key] = [];
        rooms[key] = parsed[key];
      }
    } else {
      fs.writeFileSync(DATA_FILE, JSON.stringify(rooms, null, 2));
    }
  } catch (e) {
    console.error('Ошибка чтения messages.json:', e.message);
    rooms = { ...defaultRooms };
    fs.writeFileSync(DATA_FILE, JSON.stringify(rooms, null, 2));
  }
}

function saveRooms() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(rooms, null, 2));
  } catch (e) {
    console.error('Ошибка записи messages.json:', e.message);
  }
}

loadRooms();

function broadcastOnline(room) {
  const names = [];
  onlineUsers.forEach((u) => {
    if (u.room === room) names.push(u.name);
  });
  io.to(room).emit('online', [...new Set(names)]);
}

function checkDataSize(data) {
  if (!data) return true;
  return Buffer.byteLength(data, 'utf8') <= MAX_FILE_SIZE * 1.4;
}

io.on('connection', (socket) => {
  socket.on('join', ({ name, room }) => {
    if (!name || !room) return;
    if (!rooms[room]) rooms[room] = [];

    if (socket.username && socket.room) {
      socket.leave(socket.room);
      onlineUsers.delete(socket.id);
      broadcastOnline(socket.room);
    }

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

    if (msg.type === 'image' || msg.type === 'audio' || msg.type === 'circle') {
      if (!msg.data || !checkDataSize(msg.data)) {
        socket.emit('errorMsg', 'Файл слишком большой (макс. 67 МБ)');
        return;
      }
    }

    const out = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      name: socket.username,
      type: msg.type || 'text',
      text: (msg.text || '').trim().slice(0, 2000),
      data: msg.data || null,
      duration: msg.duration || null,
      time: Date.now(),
      reactions: {}
    };

    rooms[socket.room].push(out);
    if (rooms[socket.room].length > MAX_HISTORY) {
      rooms[socket.room].shift();
    }
    saveRooms();
    io.to(socket.room).emit('message', out);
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
    const msg = rooms[socket.room].find((m) => m.id === msgId);
    if (!msg) return;
    if (!msg.reactions) msg.reactions = {};
    if (!msg.reactions[emoji]) msg.reactions[emoji] = [];
    const idx = msg.reactions[emoji].indexOf(socket.username);
    if (idx >= 0) msg.reactions[emoji].splice(idx, 1);
    else msg.reactions[emoji].push(socket.username);
    if (msg.reactions[emoji].length === 0) delete msg.reactions[emoji];
    saveRooms();
    io.to(socket.room).emit('messageUpdate', msg);
  });

  socket.on('delete', (msgId) => {
    if (!socket.room) return;
    const idx = rooms[socket.room].findIndex((m) => m.id === msgId);
    if (idx === -1) return;
    if (rooms[socket.room][idx].name !== socket.username) return;
    rooms[socket.room].splice(idx, 1);
    saveRooms();
    io.to(socket.room).emit('messageDelete', msgId);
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
  console.log('');
  console.log('========================================');
  console.log('  ЧАТ КЛАССА 2.2 BETA ЗАПУЩЕН');
  console.log('  Лимит файлов: 67 МБ');
  console.log('  Открой в браузере: http://localhost:' + PORT);
  console.log('========================================');
  console.log('');
});
