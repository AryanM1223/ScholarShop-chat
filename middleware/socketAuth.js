const jwt = require("jsonwebtoken");
const { activityLogger, errorLogger } = require("../utils/logger");
module.exports = (socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) return next(new Error("Authentication error: No token provided"));

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        socket.user = { id: decoded.id, token };
        next();
    } catch (err) {
        return next(new Error("Authentication error: Invalid token"));
    }
};
