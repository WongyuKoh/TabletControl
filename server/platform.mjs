import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

export function defaultStorage(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'TabletControl')
  if (platform === 'win32')
    return win32.join(env.APPDATA || win32.join(home, 'AppData', 'Roaming'), 'TabletControl')
  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, '.config'), 'TabletControl')
}
