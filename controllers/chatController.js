const { apiCall } = require("../utils/apiClient");
const { activityLogger, errorLogger } = require("../utils/logger");

module.exports = (io, socket) => {
    socket.rooms = new Set();

    socket.on("fetch-rooms", async({itemId}) =>{
        try {
            if(!itemId) return socket.emit("error", {message: "Item ID is required to fetch rooms"});

            // get all rooms for the item
            const allRooms = Array.from(io.sockets.adapter.rooms.keys());
            console.log("all rooms:",allRooms);

            const matchingRooms = allRooms.filter(room => room.startsWith(`${itemId}-`));
            console.log("matching rooms:",matchingRooms)

            socket.emit("rooms-list",{rooms : matchingRooms});

        } catch (error) {
            console.error("Error fetching rooms:", error);
            socket.emit("error", { message: "Failed to fetch rooms" });
        }
    });
    
    socket.on("join room", async ({ itemId, userType, buyerId }) => {
        try {
            if (!itemId) {
                return socket.emit("error", { message: "Item ID is required to join a room" });
            }
            
            console.log(`Attempting to join room for item ${itemId} as ${userType}`);
            console.log(`User token available: ${!!socket.user.token}`);
            console.log(`BuyerId parameter:`, buyerId);
            
            // Get item information to verify seller and establish room
            const apiEndpoint = `/item/${itemId}`;
            console.log(`Making API call to: ${apiEndpoint}`);
            
            const itemResponse = await apiCall(
                apiEndpoint,
                "GET",
                null,
                socket.user.token
            );
            
            if (!itemResponse) {
                console.error("API call returned no response");
                return socket.emit("error", { message: "Failed to retrieve item information - no response" });
            }
            
            console.log(`API response status: ${itemResponse.status}`);
            
            if (!itemResponse.ok) {
                let errorText = "";
                try {
                    const errorBody = await itemResponse.text();
                    errorText = errorBody;
                    console.error(`API error response: ${errorBody}`);
                } catch (readError) {
                    console.error("Could not read error response body", readError);
                }
                
                return socket.emit("error", { 
                    message: `Failed to retrieve item information - ${itemResponse.status} ${itemResponse.statusText}`,
                    details: errorText 
                });
            }
            
            const item = await itemResponse.json();
            console.log(`Retrieved item data:`, JSON.stringify(item, null, 2));
            
            const sellerId = item.sellerId || item.userId;
            const currentUserId = socket.user.id;
            
            // Verify the user's role
            if (userType === 'seller' && currentUserId !== sellerId) {
                return socket.emit("error", { message: "You are not authorized as the seller of this item" });
            }
            
            // FIXED ROOM LOGIC
            let targetRoomId;
            let chatHistory = [];
            
            if (userType === 'buyer') {
                // Buyers always create/join a room with their own ID
                targetRoomId = `${itemId}-${currentUserId}`;
                console.log(`Buyer joining room: ${targetRoomId}`);
            } else if (userType === 'seller') {
                if (buyerId && buyerId !== 'undefined' && buyerId !== 'null') {
                    // Seller is joining a specific buyer's room
                    targetRoomId = `${itemId}-${buyerId}`;
                    console.log(`Seller joining specific buyer room: ${targetRoomId}`);
                } else {
                    // Seller needs to be directed to most recent conversation
                    try {
                        const chatResponse = await apiCall(
                            `/chat/recent/${itemId}`,
                            "GET", 
                            null,
                            socket.user.token
                        );
                        
                        if (chatResponse && chatResponse.ok) {
                            const chatData = await chatResponse.json();
                            // Backend returns oldest first; find the most recent message from a buyer
                            const lastBuyerMsg = Array.isArray(chatData)
                                ? [...chatData].reverse().find(c => parseInt(c.userId) !== parseInt(sellerId))
                                : null;
                            if (lastBuyerMsg) {
                                const recentBuyerId = parseInt(lastBuyerMsg.userId);
                                targetRoomId = `${itemId}-${recentBuyerId}`;
                                
                                socket.emit("auto-connected", { 
                                    message: `Automatically connected to recent buyer (ID: ${recentBuyerId})`,
                                    buyerId: recentBuyerId
                                });
                            } else {
                                // No conversations yet - use waiting room
                                targetRoomId = `${itemId}-waiting`;
                            }
                        } else {
                            targetRoomId = `${itemId}-waiting`;
                        }
                    } catch (error) {
                        console.error("Error getting chat history:", error);
                        targetRoomId = `${itemId}-waiting`;
                    }
                }
            }
            
            // Get chat history for the specific room (not for waiting room) - UPDATED
            if (!targetRoomId.endsWith('-waiting')) {
                try {
                    const historyResponse = await apiCall(
                        `/chat/history/${targetRoomId}`,
                        "GET",
                        null,
                        socket.user.token
                    );
                    
                    if (historyResponse && historyResponse.ok) {
                        const rawHistory = await historyResponse.json();
                        
                        // Format history with consistent ID parsing
                        chatHistory = rawHistory.map(msg => ({
                            ...msg,
                            userId: parseInt(msg.userId),
                            senderId: parseInt(msg.senderId || msg.userId),
                            id: msg.id || Date.now() + Math.random()
                        }));
                        
                        console.log(`Retrieved ${chatHistory.length} messages for room ${targetRoomId}`);
                    }
                } catch (error) {
                    console.error("Error fetching chat history:", error);
                    // Continue without history - don't fail the join
                }
            }
            
            // Join the determined room
            socket.join(targetRoomId);
            console.log(`Successfully joined room: ${targetRoomId}`);
            
            // Notify client they've joined successfully
            socket.emit("room-joined", { 
                roomId: targetRoomId,
                userType: userType,
                messages: chatHistory, // Send formatted chat history
                item: {
                    id: item.id,
                    title: item.title || 'Item',
                }
            });
            
            // Notify others in the room
            socket.to(targetRoomId).emit("user-joined", { 
                userId: currentUserId,
                userType: userType,
                roomId: targetRoomId
            });
            
            activityLogger.info(`User ${currentUserId} joined room ${targetRoomId} as ${userType}`);
            
        } catch (error) {
            console.error("Error in join room:", error);
            errorLogger.error("Error in join room:", error);
            socket.emit("error", { 
                message: "Failed to join room due to server error",
                details: error.message 
            });
        }
    });
    
    // Add a new event to allow sellers to switch between buyer conversations
    socket.on("switch-buyer", ({ itemId, buyerId }) => {
        try {
            if (!itemId || !buyerId) {
                return socket.emit("error", { message: "Item ID and buyer ID are required" });
            }
            
            const roomId = `${itemId}-${buyerId}`;
            
            // Leave all rooms that start with itemId-
            for (const room of socket.rooms) {
                if (room.startsWith(`${itemId}-`) && room !== socket.id) {
                    socket.leave(room);
                }
            }
            
            // Join the new room
            socket.join(roomId);
            socket.emit("room-switched", { roomId });
            
            activityLogger.info(`User ${socket.user.id} switched to room ${roomId}`);
        } catch (error) {
            console.error("Error switching rooms:", error);
            errorLogger.error("Error switching rooms:", error);
            socket.emit("error", { message: "Failed to switch rooms" });
        }
    });

    // UPDATED send-message handler with consistent user ID handling
    socket.on("send-message", async ({ roomId, message }) => {
        try {
            if (!message) {
                return socket.emit("error-message", { error: "Cannot send empty message" });
            }

            // Extract itemId and buyerId from roomId
            const [itemId, buyerId] = roomId.split("-");
            if (!itemId || !buyerId) {
                return socket.emit("error-message", { error: "Invalid room ID format" });
            }

            // Skip storing messages in the waiting room
            if (buyerId === 'waiting') {
                // Just broadcast locally without storing
                io.to(roomId).emit("receive-message", {
                    userId: parseInt(socket.user.id), // Ensure it's a number
                    senderId: parseInt(socket.user.id), // Ensure it's a number
                    message: message,
                    timestamp: new Date().toISOString(),
                    roomId: roomId
                });
                return;
            }

            const messagePayload = {
                roomId: roomId,
                message: message,
                senderId: parseInt(socket.user.id) // Ensure it's a number
            };

            // Call backend to store the message
            const storeResponse = await apiCall(
                `/chat/store-message`,
                "POST",
                messagePayload,
                socket.user.token
            );

            if (!storeResponse || !storeResponse.ok) {
                console.error("Failed to store message:", storeResponse?.statusText);
                return socket.emit("error-message", { error: "Failed to store message" });
            }

            const messageData = await storeResponse.json();
            console.log("Message stored successfully:", messageData);

            // Broadcast to the room including sender with consistent data
            const broadcastData = {
                userId: parseInt(socket.user.id),
                senderId: parseInt(socket.user.id), 
                message: message,
                timestamp: new Date().toISOString(),
                roomId: roomId,
                id: messageData.id || Date.now(), // Ensure we have an ID
                ...messageData
            };

            console.log("Broadcasting message:", broadcastData);
            io.to(roomId).emit("receive-message", broadcastData);

            activityLogger.info(`Message sent in room ${roomId} by user ${socket.user.id}`);

        } catch (error) {
            console.error("Error in send-message:", error);
            errorLogger.error("Error in send-message:", error);
            socket.emit("error-message", { error: "Failed to send message" });
        }
    });
};