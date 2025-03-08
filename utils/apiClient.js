const MOCK_RESPONSES = process.env.MOCK_RESPONSES === "true";
exports.apiCall = async (endpoint, method, body = {}, token) => {
  const url = `${process.env.API_ENDPOINT}${endpoint}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };

  try {
    const response = await fetch(url, {
      method,
      headers,
      body: method !== "GET" ? JSON.stringify(body) : undefined,
    });
    return response;
  } catch (err) {
    console.error(`API call failed: ${method} ${url}`, err);
    throw err;
  }
};
