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
            
            // SIMPLIFIED ROOM LOGIC
            let targetRoomId;
            
            if (userType === 'buyer') {
                // Buyers always join a room specific to them and the item
                targetRoomId = `${itemId}-${currentUserId}`;
            } else if (userType === 'seller') {
                if (buyerId && buyerId !== 'all') {
                    // If a specific buyer ID is provided, join that buyer's room
                    targetRoomId = `${itemId}-${buyerId}`;
                } else {
                    // Get most recent chat messages for this item to find a buyer
                    try {
                        // Try to get chat history directly
                        const chatResponse = await apiCall(
                            `/chat/recent/${itemId}`,
                            "GET", 
                            null,
                            socket.user.token
                        );
                        
                        if (chatResponse && chatResponse.ok) {
                            const chatData = await chatResponse.json();
                            if (chatData && chatData.length > 0) {
                                // Use most recent conversation's buyer
                                const recentBuyerId = chatData[0].userId;
                                targetRoomId = `${itemId}-${recentBuyerId}`;
                                
                                // Send notification that we've connected to the most recent buyer
                                socket.emit("auto-connected", { 
                                    message: `Automatically connected to recent buyer (ID: ${recentBuyerId})`,
                                    buyerId: recentBuyerId
                                });
                            } else {
                                // Fallback to a waiting room if no chats
                                targetRoomId = `${itemId}-waiting`;
                            }
                        } else {
                            // If API fails, fallback to waiting room
                            targetRoomId = `${itemId}-waiting`;
                        }
                    } catch (error) {
                        console.error("Error getting chat history:", error);
                        targetRoomId = `${itemId}-waiting`;
                    }
                }
            }
            
            // Join the determined room
            socket.join(targetRoomId);
            
            // Notify client they've joined successfully
            socket.emit("room-joined", { 
                roomId: targetRoomId,
                userType: userType,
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
                    userId: socket.user.id,
                    senderId: socket.user.id,
                    message: message,
                    timestamp: new Date().toISOString()
                });
                return;
            }
    
            const messagePayload = {
                roomId: roomId,
                message: message,
                senderId: socket.user.id
            };
    
            // Call backend to store the message
            const storeResponse = await apiCall(
                `/chat/store-message`,
                "POST",
                messagePayload,
                socket.user.token
            );
    
            if (!storeResponse || !storeResponse.ok) {
                return socket.emit("error-message", { error: "Failed to store message" });
            }
    
            const messageData = await storeResponse.json();
    
            // Broadcast to the room including sender
            io.to(roomId).emit("receive-message", {
                userId: socket.user.id,
                senderId: socket.user.id, // For clarity in client
                message: message,
                timestamp: new Date().toISOString(),
                ...messageData
            });
    
            activityLogger.info(`Message sent in room ${roomId} by user ${socket.user.id}`);
    
        } catch (error) {
            errorLogger.error("Error in send-message:", error);
            socket.emit("error-message", { error: "Failed to send message" });
        }
    });
};