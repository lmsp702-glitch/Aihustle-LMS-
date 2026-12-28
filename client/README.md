# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.

## Google sign-in configuration

The frontend reads the public OAuth client ID from `VITE_GOOGLE_CLIENT_ID`. For
local development, copy `.env.example` to `.env.local`, set the ID for the same
Web application OAuth client configured by the backend, and restart Vite. For a
Vercel deployment, set `VITE_GOOGLE_CLIENT_ID` in the frontend project's
Environment Variables and redeploy.

Keep the matching `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the backend
environment only. Never expose the client secret to Vite or the browser.

In Google Cloud Console, configure the OAuth client as a **Web application**.
Add every frontend origin (including scheme and port) to **Authorized
JavaScript origins** and **Authorized redirect URIs**. The popup authorization
code flow has no separate callback page: the browser sends the code to the
backend, and the backend exchanges it using the frontend origin as
`redirect_uri`. The backend's `FRONTEND_ORIGINS` must include those same origins.
For local Vite development, the default origins are `http://localhost:5173` and
`http://127.0.0.1:5173`; add your deployed frontend origin as well.
