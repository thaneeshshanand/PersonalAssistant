import { app, Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * The menu bar across the top of the screen. Electron's built-in one offers
 * Reload, developer tools and links that open a browser; this one has only
 * what the app needs. Developer items exist in unpackaged builds alone.
 */
export function installApplicationMenu(actions: { open(): void }): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Assistant',
      submenu: [
        { role: 'about', label: 'About Assistant' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Assistant' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Assistant' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'close' },
        { type: 'separator' },
        { label: 'Assistant', accelerator: 'CmdOrCtrl+0', click: actions.open },
      ],
    },
  ];
  if (!app.isPackaged) {
    template.push({ label: 'Develop', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }] });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
