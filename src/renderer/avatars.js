'use strict';
/* 内置动态头像：纯原创 SVG + SMIL 动画，无任何图片/图标库素材。
   avatarSVG(id, animated) -> svg 字符串。animated=false 时剥掉动画节点（离线灰色静止用）。 */
(function () {
  let uid = 0;
  const DEFS = [
    { id: 'orbit', name: '小行星', bg: ['#2b3a67', '#10182e'], body: (u) => `
      <circle cx="32" cy="34" r="13" fill="#f2b879"/>
      <circle cx="27" cy="30" r="3" fill="#e09a55"/><circle cx="37" cy="39" r="2.2" fill="#e09a55"/>
      <ellipse cx="32" cy="36" rx="24" ry="7" fill="none" stroke="#8fd0ff" stroke-width="3" transform="rotate(-14 32 36)"/>
      <g><circle cx="56" cy="30" r="3.4" fill="#ffe9a8"/>
        <animateTransform attributeName="transform" type="rotate" from="0 32 34" to="360 32 34" dur="4s" repeatCount="indefinite"/></g>
      <circle cx="14" cy="14" r="1.6" fill="#fff"><animate attributeName="opacity" values="1;.2;1" dur="1.6s" repeatCount="indefinite"/></circle>
      <circle cx="50" cy="12" r="1.3" fill="#fff"><animate attributeName="opacity" values=".2;1;.2" dur="2.1s" repeatCount="indefinite"/></circle>` },
    { id: 'blob', name: '弹弹团', bg: ['#ffe3ec', '#ffc2d4'], body: () => `
      <g><path d="M14 46 Q14 20 32 20 Q50 20 50 46 Q50 52 42 52 L22 52 Q14 52 14 46Z" fill="#ff8fab"/>
        <animateTransform attributeName="transform" type="translate" values="0 0;0 -5;0 0" dur="1.1s" repeatCount="indefinite"/></g>
      <g><circle cx="26" cy="38" r="2.6" fill="#40222c"/><circle cx="38" cy="38" r="2.6" fill="#40222c"/>
        <path d="M28 44 Q32 47 36 44" stroke="#40222c" stroke-width="2.2" fill="none" stroke-linecap="round"/>
        <circle cx="20" cy="43" r="3" fill="#ffb3c6"/><circle cx="44" cy="43" r="3" fill="#ffb3c6"/>
        <animateTransform attributeName="transform" type="translate" values="0 0;0 -5;0 0" dur="1.1s" repeatCount="indefinite"/></g>` },
    { id: 'flower', name: '转转花', bg: ['#e6f7e9', '#bfe8c9'], body: () => `
      <g>${[0, 60, 120, 180, 240, 300].map(a =>
        `<ellipse cx="32" cy="17" rx="7" ry="12" fill="#ff9ecb" transform="rotate(${a} 32 32)"/>`).join('')}
        <animateTransform attributeName="transform" type="rotate" from="0 32 32" to="360 32 32" dur="9s" repeatCount="indefinite"/></g>
      <circle cx="32" cy="32" r="8" fill="#ffd93d"/>
      <circle cx="29.5" cy="31" r="1.4" fill="#6b4e00"/><circle cx="34.5" cy="31" r="1.4" fill="#6b4e00"/>
      <path d="M29 35 Q32 37.5 35 35" stroke="#6b4e00" stroke-width="1.8" fill="none" stroke-linecap="round"/>` },
    { id: 'cat', name: '眨眼猫', bg: ['#fff3d6', '#ffe0a3'], body: () => `
      <path d="M18 26 L15 12 L28 19Z" fill="#f4a261"/><path d="M46 26 L49 12 L36 19Z" fill="#f4a261"/>
      <path d="M19.5 23 L18 16 L25 20Z" fill="#ffd6ba"/><path d="M44.5 23 L46 16 L39 20Z" fill="#ffd6ba"/>
      <circle cx="32" cy="36" r="17" fill="#f4a261"/>
      <ellipse cx="25" cy="34" rx="2.6" ry="3.2" fill="#33302b">
        <animate attributeName="ry" values="3.2;3.2;.3;3.2" keyTimes="0;.88;.94;1" dur="3.4s" repeatCount="indefinite"/></ellipse>
      <ellipse cx="39" cy="34" rx="2.6" ry="3.2" fill="#33302b">
        <animate attributeName="ry" values="3.2;3.2;.3;3.2" keyTimes="0;.88;.94;1" dur="3.4s" repeatCount="indefinite"/></ellipse>
      <path d="M30 40 Q32 41.6 34 40" stroke="#33302b" stroke-width="1.8" fill="none" stroke-linecap="round"/>
      <path d="M12 38 L20 39 M13 44 L20 42 M52 38 L44 39 M51 44 L44 42" stroke="#c97b3f" stroke-width="1.6" stroke-linecap="round"/>
      <g><path d="M32 52 Q30 56 26 55" stroke="#f4a261" stroke-width="4" fill="none" stroke-linecap="round">
        <animateTransform attributeName="transform" type="rotate" values="-8 32 52;14 32 52;-8 32 52" dur="1.8s" repeatCount="indefinite"/></g>` },
    { id: 'jelly', name: '水母', bg: ['#173a5e', '#0b1e33'], body: () => `
      <g><path d="M17 34 Q17 15 32 15 Q47 15 47 34 Q42 30 37 34 Q32 30 27 34 Q22 30 17 34Z" fill="#7fd8ff" opacity=".92"/>
        ${[22, 27, 32, 37, 42].map(x =>
          `<path d="M${x} 34 Q${x - 3} 42 ${x} 50" stroke="#bdeaff" stroke-width="2.4" fill="none" stroke-linecap="round">
             <animate attributeName="d" values="M${x} 34 Q${x - 3} 42 ${x} 50;M${x} 34 Q${x + 3} 42 ${x} 50;M${x} 34 Q${x - 3} 42 ${x} 50" dur="2s" repeatCount="indefinite"/></path>`).join('')}
        <circle cx="27" cy="26" r="1.8" fill="#0b2a44"/><circle cx="37" cy="26" r="1.8" fill="#0b2a44"/>
        <animateTransform attributeName="transform" type="translate" values="0 2;0 -3;0 2" dur="2.6s" repeatCount="indefinite"/></g>
      <circle cx="13" cy="48" r="1.8" fill="#bdeaff"><animate attributeName="cy" values="52;40" dur="3s" repeatCount="indefinite"/><animate attributeName="opacity" values=".9;0" dur="3s" repeatCount="indefinite"/></circle>
      <circle cx="52" cy="44" r="1.4" fill="#bdeaff"><animate attributeName="cy" values="50;36" dur="2.4s" repeatCount="indefinite"/><animate attributeName="opacity" values=".9;0" dur="2.4s" repeatCount="indefinite"/></circle>` },
    { id: 'rocket', name: '小火箭', bg: ['#2d2a55', '#171433'], body: () => `
      <circle cx="14" cy="16" r="1.5" fill="#fff"><animate attributeName="opacity" values="1;.2;1" dur="1.4s" repeatCount="indefinite"/></circle>
      <circle cx="52" cy="22" r="1.2" fill="#fff"><animate attributeName="opacity" values=".2;1;.2" dur="1.9s" repeatCount="indefinite"/></circle>
      <g><path d="M32 8 Q41 18 41 32 L23 32 Q23 18 32 8Z" fill="#f1fa8c"/>
        <circle cx="32" cy="23" r="4.6" fill="#8fd0ff" stroke="#e8e6ff" stroke-width="2"/>
        <path d="M23 30 Q16 38 17 44 L24 40Z" fill="#ff6b81"/><path d="M41 30 Q48 38 47 44 L40 40Z" fill="#ff6b81"/>
        <rect x="25" y="32" width="14" height="5" rx="2" fill="#c9c6ff"/>
        <path d="M27 38 Q32 52 37 38 Q32 43 27 38Z" fill="#ffb347">
          <animate attributeName="d" values="M27 38 Q32 52 37 38 Q32 43 27 38Z;M27 38 Q32 46 37 38 Q32 41 27 38Z;M27 38 Q32 52 37 38 Q32 43 27 38Z" dur=".45s" repeatCount="indefinite"/></path>
        <animateTransform attributeName="transform" type="translate" values="0 0;0 -3;0 0" dur="1.6s" repeatCount="indefinite"/></g>` },
    { id: 'wave', name: '海浪鱼', bg: ['#d8f4ff', '#a8e0ff'], body: () => `
      <path d="M0 44 Q10 36 20 44 T40 44 T64 44 L64 64 L0 64Z" fill="#3aa7d6" opacity=".75">
        <animate attributeName="d" values="M0 44 Q10 36 20 44 T40 44 T64 44 L64 64 L0 64Z;M0 44 Q10 52 20 44 T40 44 T64 44 L64 64 L0 64Z;M0 44 Q10 36 20 44 T40 44 T64 44 L64 64 L0 64Z" dur="2.2s" repeatCount="indefinite"/></path>
      <g><path d="M16 30 Q28 18 42 30 Q28 42 16 30Z" fill="#ff9f43"/>
        <path d="M42 30 L54 21 L54 39Z" fill="#ff7f2a"/>
        <circle cx="25" cy="28" r="2.2" fill="#402a00"/>
        <path d="M30 24 Q34 30 30 36" stroke="#e07b1f" stroke-width="2" fill="none"/>
        <animateTransform attributeName="transform" type="translate" values="-3 0;3 -2;-3 0" dur="2.4s" repeatCount="indefinite"/></g>
      <circle cx="18" cy="16" r="2" fill="#fff" opacity=".85"><animate attributeName="cy" values="20;8" dur="2s" repeatCount="indefinite"/><animate attributeName="opacity" values=".85;0" dur="2s" repeatCount="indefinite"/></circle>` },
    { id: 'star', name: '闪闪星', bg: ['#3b2d5c', '#1e1638'], body: () => `
      <g><path d="M32 10 L38 26 L55 27 L42 37 L46 54 L32 44 L18 54 L22 37 L9 27 L26 26Z" fill="#ffd93d"/>
        <animateTransform attributeName="transform" type="rotate" values="-7 32 32;7 32 32;-7 32 32" dur="2.8s" repeatCount="indefinite"/></g>
      <circle cx="28" cy="32" r="1.9" fill="#6b4e00"/><circle cx="36" cy="32" r="1.9" fill="#6b4e00"/>
      <path d="M28.5 37 Q32 40 35.5 37" stroke="#6b4e00" stroke-width="2" fill="none" stroke-linecap="round"/>
      <path d="M12 12 l1.6 4 4 1.6 -4 1.6 -1.6 4 -1.6 -4 -4 -1.6 4 -1.6Z" fill="#fff">
        <animate attributeName="opacity" values="1;.25;1" dur="1.5s" repeatCount="indefinite"/></path>
      <path d="M52 46 l1.2 3 3 1.2 -3 1.2 -1.2 3 -1.2 -3 -3 -1.2 3 -1.2Z" fill="#fff">
        <animate attributeName="opacity" values=".25;1;.25" dur="1.8s" repeatCount="indefinite"/></path>` },
  ];
  function avatarSVG(id, animated) {
    const def = DEFS.find(d => d.id === id) || DEFS[0];
    const u = 'g' + (++uid);
    let inner = def.body(u);
    if (!animated) inner = inner.replace(/<animate[^>]*(\/>|>[\s\S]*?<\/animate>)/g, '');
    return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
      `<defs><linearGradient id="${u}" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="${def.bg[0]}"/><stop offset="1" stop-color="${def.bg[1]}"/></linearGradient></defs>` +
      `<rect width="64" height="64" fill="url(#${u})"/>${inner}</svg>`;
  }
  window.BoundlessAvatars = { list: DEFS.map(d => ({ id: d.id, name: d.name })), avatarSVG };
})();
