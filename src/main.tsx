import { createRoot } from 'react-dom/client'
import App from './App'
import { finishSpotifyLogin } from './providers/spotify'
import { loadPlugins } from './lib/plugins'
import { initImg } from './lib/imgcache'
import '@fontsource-variable/inter'
import '@fontsource-variable/bricolage-grotesque'
import './styles.css'

Promise.all([finishSpotifyLogin(), loadPlugins().catch(() => {}), initImg()]).finally(() => createRoot(document.getElementById('root')!).render(<App />))
