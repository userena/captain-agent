const storageKey = 'pang.background';
const gradients = [
  ['핑크 라일락', '#ff87c4', '#a999ff'],
  ['피치 소다', '#ff889c', '#ffcd75'],
  ['솜사탕', '#f69ee4', '#73ccff'],
  ['민트 라군', '#7de6ca', '#60afff'],
  ['오로라', '#87efe9', '#a374fa'],
  ['별밤', '#7163ce', '#232052'],
];
const solids = [
  ['딸기 우유', '#ffc6df'],
  ['살구', '#ffceae'],
  ['버터', '#ffe8a8'],
  ['민트', '#a7eadb'],
  ['라벤더', '#c9b8ff'],
  ['자정', '#261d46'],
];
const defaults = gradients[0].slice(1);
const valid = colors => Array.isArray(colors) && [1, 2].includes(colors.length) &&
  colors.every(color => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color));

function load() {
  try {
    // Older saved backgrounds are pairs. A single colour selects solid mode.
    const colors = JSON.parse(localStorage.getItem(storageKey));
    if (valid(colors)) return colors.map(color => color.toLowerCase());
  } catch { /* A private window can block browser storage. */ }
  return defaults;
}

function channels(hex) {
  return hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255);
}

function apply(element, colors) {
  element.style.setProperty('--bg-first', colors[0]);
  element.style.setProperty('--bg-second', colors[1] ?? colors[0]);
  element.dataset.bgMode = colors.length === 1 ? 'solid' : 'gradient';
  if (colors.length === 1) {
    // Choose contrasting text without tinting the requested background.
    const [r,g,b] = channels(colors[0]).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    const luminance = .2126 * r + .7152 * g + .0722 * b;
    element.style.setProperty('--solid-ink', luminance < .18 ? '#ffffff' : luminance < .28 ? '#090407' : '#371934');
    return;
  }
  // Dark custom colours need a lighter wash under the dashboard text.
  const darkest = Math.min(...colors.map(color => {
    const [r, g, b] = channels(color);
    return r * .21 + g * .72 + b * .07;
  }));
  element.style.setProperty('--bg-wash', String(Math.max(.13, .78 - darkest)));
}

export function createBackground({ modal, close, notify, svg }) {
  let saved = load();
  apply(document.body, saved);

  return function showBackground() {
    modal('배경 색상', `
      <div id="bgModes" role="group" aria-label="배경 종류">
        <button type="button" id="bgSolid">단색</button>
        <button type="button" id="bgGradient">그라데이션</button>
      </div>
      <div id="bgPreview" class="bg-mesh" role="img" aria-label="배경 미리보기"></div>
      <div id="bgPresets" role="group" aria-label="배경 선택"></div>
      <div id="bgColors"></div>
      <div id="bgButtons">
        <button type="button" id="bgReset">${svg('RotateCcw')}기본값</button>
        <button type="button" id="bgCancel" class="soft">취소</button>
        <button type="button" id="bgSave" class="primary">저장</button>
      </div>`);

    const sheet = document.querySelector('#sheet');
    const solid = sheet.querySelector('#bgSolid');
    const gradient = sheet.querySelector('#bgGradient');
    const list = sheet.querySelector('#bgPresets');
    const picker = sheet.querySelector('#bgColors');
    const drafts = { solid: solids[0].slice(1), gradient: defaults };
    let draft = saved;

    function select(colors) {
      const single = colors.length === 1;
      const mode = single ? 'solid' : 'gradient';
      const presets = single ? solids : gradients;
      const labels = single ? ['단색 직접 선택'] : ['첫 번째 색', '두 번째 색'];
      solid.setAttribute('aria-pressed', String(single));
      gradient.setAttribute('aria-pressed', String(!single));
      list.innerHTML = presets.map(([name]) => `
        <button type="button" aria-pressed="false">
          <span class="bg-mesh">${svg('Check')}</span>${name}
        </button>`).join('');
      picker.innerHTML = labels.map(label => `
        <label><input type="color" ${single ? 'id="bgSolidColor"' : ''} aria-label="${label}">
          <span>${label}<small></small></span></label>`).join('');
      const buttons = list.querySelectorAll('button');
      const inputs = [...picker.querySelectorAll('input')];
      function preview(next) {
        draft = drafts[mode] = next;
        apply(document.body, next);
        const selected = presets.findIndex(p => next.every((color, i) => p[i + 1] === color));
        buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(selected === i)));
        inputs.forEach((input, i) => {
          if (input.value !== next[i]) input.value = next[i];
          input.parentElement.querySelector('small').textContent = next[i].toUpperCase();
        });
      }
      buttons.forEach((button, i) => {
        const colors = presets[i].slice(1);
        apply(button, colors);
        button.onclick = () => preview(colors);
      });
      for (const input of inputs) {
        input.oninput = input.onchange = () => preview(inputs.map(el => el.value));
      }
      preview(colors);
    }
    solid.onclick = () => select(drafts.solid);
    gradient.onclick = () => select(drafts.gradient);
    select(saved);

    // X, Escape and Cancel all close the same dialog. Only Save commits a draft.
    sheet.addEventListener('close', () => apply(document.body, saved), { once: true });
    sheet.querySelector('#bgReset').onclick = () => select(defaults);
    sheet.querySelector('#bgCancel').onclick = close;
    sheet.querySelector('#bgSave').onclick = () => {
      saved = draft;
      close();
      try {
        localStorage.setItem(storageKey, JSON.stringify(saved));
        notify('이 브라우저에 배경을 저장했어요.');
      } catch {
        notify('브라우저 저장소를 사용할 수 없어 이번에만 적용했어요.');
      }
    };
  };
}
