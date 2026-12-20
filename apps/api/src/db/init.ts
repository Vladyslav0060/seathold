import { systemClock } from '../clock.js'
import { databasePath, openDatabase } from './database.js'
import { migrate } from './schema.js'
import { seed } from './seed.js'

const path = databasePath()
const db = openDatabase(path)
try {
  migrate(db)
  seed(db, systemClock)
  console.log(`Database initialized: ${path}`)
} finally {
  db.close()
}
