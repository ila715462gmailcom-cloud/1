const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const DATA_FILE = './messages.json';
let rooms = { 'Общий': [], 'Домашка': [], 'Флуд': [] };

if (fs.existsSync(DATA_FILE)) {
  try {
    rooms = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {
    console.log('Не удалось прочитать messages.json, начинаю с пустого');
  }
}

function saveRooms() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(rooms));
}

io.on('connection', (socket) => {
  socket.on('join', ({ name, room }) => {
    if (!rooms[room]) rooms[room] = [];
    socket.username = name;
    socket.room = room;
    socket.join(room);
    socket.emit('history', rooms[room].slice(-100));
    socket.to(room).emit('system', `${name} зашёл в чат`);
  });

  socket.on('message', (text) => {
    if (!socket.room || !text.trim()) return;
    const msg = { name: socket.username, text: text.trim(), time: Date.now() };
    rooms[socket.room].push(msg);
    if (rooms[socket.room].length > 200) rooms[socket.room].shift();
    saveRooms();
    io.to(socket.room).emit('message', msg);
  });

  socket.on('switchRoom', (room) => {
    if (!rooms[room]) rooms[room] = [];
    const old = socket.room;
    if (old) {
      socket.leave(old);
      socket.to(old).emit('system', `${socket.username} вышел`);
    }
    socket.room = room;
    socket.join(room);
    socket.emit('history', rooms[room].slice(-100));
    socket.to(room).emit('system', `${socket.username} зашёл в чат`);
  });

  socket.on('disconnect', () => {
    if (socket.room && socket.username) {
      socket.to(socket.room).emit('system', `${socket.username} вышел`);
    }
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log('');
  console.log('========================================');
  console.log('  ЧАТ КЛАССА ЗАПУЩЕН');
  console.log('  Открой в браузере: http://localhost:' + PORT);
  console.log('========================================');
  console.log('');
});
