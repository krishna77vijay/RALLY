import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import venueHandler from './api/venue-search.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'rally-venue-search-api',
      configureServer(server) {
        server.middlewares.use('/api/venues', (req, res) => {
          if (!req.url?.startsWith('/')) req.url = `/${req.url || ''}`
          Promise.resolve(venueHandler(req, res)).catch((error) => {
            console.error('RALLY venue API middleware failed:', error)
            if (!res.headersSent) {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Venue search is unavailable.' }))
            }
          })
        })
      },
    },
  ],
})
