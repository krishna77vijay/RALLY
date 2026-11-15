import { createClient } from '@supabase/supabase-js'
import './rally-age.js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim()
const supabasePublishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()

if (!supabaseUrl || !supabasePublishableKey) {
  window.rallySupabaseConfigError =
    'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.local, then restart Vite.'
  console.error(window.rallySupabaseConfigError)
} else {
  window.rallySupabase = createClient(supabaseUrl, supabasePublishableKey)
}