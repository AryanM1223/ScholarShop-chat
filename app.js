require("dotenv").config({ path: "./config/config.env" });
const http = require("http");
const socket = require("socket.io");
const socketAuth = require("./middleware/socketAuth");
const chatController = require("./controllers/chatController");

const server = http.createServer();

const io = require("socket.io")(server,{
    cors:{
        origin:"*",
    }
});

io.use(require("./middleware/socketAuth"));


io.on("connection", (socket) => {
    console.log(`Socket connected: ${socket.user?.id || socket.id}`);
    chatController(io, socket);
  
    socket.on("disconnect", () => {
      console.log(`Socket disconnected: ${socket.user?.id || socket.id}`);
    });
  });
  
  const PORT = process.env.PORT || 3001;
  server.listen(PORT, () => {
    console.log(`Socket server running on port ${PORT}`);
  });
  
  module.exports = { server, io };
  