import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Spotify only accepts 127.0.0.1 (not "localhost") as a loopback redirect URI.
export default defineConfig({ plugins: [react()], server: { host: '127.0.0.1', port: 5173, watch: { ignored: ['**/src-tauri/**'] } } })
