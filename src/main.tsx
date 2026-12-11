import { createRoot } from 'react-dom/client'
import App from './App'
import { finishSpotifyLogin } from './providers/spotify'
import { loadPlugins } from './plugins'
import { initImg } from './imgcache'
import '@fontsource-variable/inter'
import './styles.css'

Promise.all([finishSpotifyLogin(), loadPlugins().catch(() => {}), initImg()]).finally(() => createRoot(document.getElementById('root')!).render(<App />))
