async function applyTheme(themeName) {
  try {
    const response = await fetch('themes.json');
    const themes = await response.json();
    const theme = themes[themeName];

    if (!theme) {
      console.warn(`Theme "${themeName}" not found.`);
      return;
    }

    const root = document.documentElement;
    for (const [variable, value] of Object.entries(theme)) {
      // Ensures '--' prefix is included even if omitted in JSON
      const cssVar = variable.startsWith('--') ? variable : `--${variable}`;
      root.style.setProperty(cssVar, value);
    }
  } catch (error) {
    console.error('Error loading themes.json:', error);
  }
}
