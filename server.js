// ONE Desk starts here. The code lives in src/ (TypeScript, run as it is): src/server.ts sets up the app; src/modules/* are the features
// (canteen, mail desk, leads, food); src/lib/* are the shared helpers; src/db.ts is the database and its schema.
// This file stays at the top so pm2, `npm start`, deploy.sh and the tests all start the app the same way.
import './src/server.ts';
