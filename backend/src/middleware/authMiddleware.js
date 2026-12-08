// Public mode: no admin token required. Everyone can use the app.
const authMiddleware = (req, res, next) => next();
export default authMiddleware;
