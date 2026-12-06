// Code Gate Invariant Verifier for Hà Gym PWA (v22+)
// Checks syntax + auto-save + v21->v22 state rescue + Google Sheet exact name parity + Apps Script upsert logic
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');

function assert(cond, msg) {
  if (!cond) {
    console.error(`[FAIL] ${msg}`);
    process.exit(1);
  }
}

// 1. Syntax check all JS / GS files
['app.js', 'sw.js', 'google-apps-script.gs'].forEach((file) => {
  const full = path.join(root, file);
  const src = fs.readFileSync(full, 'utf8');
  try {
    new vm.Script(src, { filename: file });
  } catch (err) {
    console.error(`[SYNTAX ERROR] ${file}:`, err.message);
    process.exit(1);
  }
});

// 2. Cache version consistency gate (index.html, sw.js, app.js)
const htmlSrc = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const swSrc = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

const appSwVer = (appSrc.match(/sw\.js\?v=(\d+)/) || [])[1];
const htmlAppVer = (htmlSrc.match(/app\.js\?v=(\d+)/) || [])[1];
const htmlCssVer = (htmlSrc.match(/styles\.css\?v=(\d+)/) || [])[1];
const swCacheVer = (swSrc.match(/ha-gym-apple-v(\d+)/) || [])[1];
assert(appSwVer && appSwVer === htmlAppVer && appSwVer === htmlCssVer && appSwVer === swCacheVer,
  `Version mismatch across files: app->sw=${appSwVer}, html->app=${htmlAppVer}, html->css=${htmlCssVer}, sw=${swCacheVer}`);

// 3. VM Runtime Simulation for app.js
function createAppEnv(initialStorage = {}, mockInputs = {}) {
  const store = { ...initialStorage };
  const domElements = {};
  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    performance: { now: () => 0 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    AudioContext: function () {},
    webkitAudioContext: function () {},
    navigator: { vibrate: () => {}, clipboard: { writeText: async () => {} } },
    fetch: async () => ({ ok: false }),
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    document: {
      getElementById: (id) => {
        if (id in mockInputs) {
          return { value: mockInputs[id], innerHTML: '', textContent: '', style: {}, classList: { add: () => {}, remove: () => {}, toggle: () => {} } };
        }
        if (!domElements[id]) {
          domElements[id] = { value: '', innerHTML: '', textContent: '', style: {}, classList: { add: () => {}, remove: () => {}, toggle: () => {} } };
        }
        return domElements[id];
      },
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    window: {
      matchMedia: () => ({ matches: true }),
      addEventListener: () => {},
      location: { pathname: '/', reload: () => {}, replace: () => {} }
    }
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(
    appSrc + '\n;globalThis.__api = { getState: () => state, DEFAULT_WEBHOOK_URL, INITIAL_LOGS, EXERCISES, COMPOUND_EX_IDS, isCompoundExerciseName, SL_WORKOUT_A_IDS, SL_WORKOUT_B_IDS, FOREARM_EX_IDS, REAL_GYM_PHOTOS, GOLDEN_40_TARGETS, getCurrentBodyProfile, onBlueprintSlide, submitBodyMeasurement, saveQuickForearmCm, getTodayExercises, getTargetSetsCount, getTargetRepRange, getTargetRestSec, getExerciseStats, getExerciseCalorieInfo, calculateEnergyStats, calculateStreakStats, openStreakSheet, startExerciseTimer, toggleSessionTimer, resetSessionTimer, getSessionTimerSec, setWorkoutMode, setStrongLiftsVariant, getRecommendedSlVariant, switchTab, loadState, toggleSetDone, renderTodayTab, renderForearmTab, renderProgressTab, renderCardioBodyTab, getTodayDateKey };',
    sandbox
  );
  return { ...sandbox.__api, domElements: () => domElements };
}

const now = new Date();
const todayStr = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;

// Test A: Real gym photos exist, EX04 locked on T2 MULTI PRESS, EX14 Farmer Hold card active (22 sets), monotonic floors (2 -> 1)
const env0 = createAppEnv({});
env0.loadState();
assert(env0.DEFAULT_WEBHOOK_URL && env0.DEFAULT_WEBHOOK_URL.startsWith('https://script.google.com/macros/s/') && env0.getState().webhookUrl === env0.DEFAULT_WEBHOOK_URL,
  'DEFAULT_WEBHOOK_URL must be hardcoded to the live Google Apps Script /exec endpoint');
assert(env0.INITIAL_LOGS.length === 58 && env0.INITIAL_LOGS.some(l => l.date === '01/12/2026'),
  `Expected 58 canonical INITIAL_LOGS rows synced through 01/12/2026, got ${env0.INITIAL_LOGS.length}`);
assert(env0.EXERCISES.length === 22, `Expected 22 canonical exercises, got ${env0.EXERCISES.length}`);
const ex01 = env0.EXERCISES.find((e) => e.id === 'EX01');
assert(ex01 && ex01.wUnit === 'kg/bên' && ex01.inc === 5 && env0.getState().todaySession.EX01.weight === 90 && env0.getState().exTargets3M.EX01 === 120,
  'EX01 Leg Press must default to kg/bên, +5kg/bên step, 90 kg/bên next working weight, and 120 kg/bên 3M target');

const ex08 = env0.EXERCISES.find((e) => e.id === 'EX08');
const ex09 = env0.EXERCISES.find((e) => e.id === 'EX09');
assert(ex08 && ex08.wUnit === 'kg/bên' && ex08.inc === 2.5 && env0.getState().todaySession.EX08.weight === 32.5 && env0.getState().exTargets3M.EX08 === 40,
  `EX08 Yellow Incline Press must use kg/bên, +2.5 step, 32.5 kg/bên working weight, and 40 kg/bên target (got ${env0.getState().todaySession.EX08.weight})`);
assert(ex09 && ex09.wUnit === 'kg/bên' && ex09.inc === 2.5 && env0.getState().todaySession.EX09.weight === 30 && env0.getState().exTargets3M.EX09 === 40,
  `EX09 Seated Row must use kg/bên, +2.5 step, 30 kg/bên working weight, and 40 kg/bên target (got ${env0.getState().todaySession.EX09.weight})`);

const ex15 = env0.EXERCISES.find((e) => e.id === 'EX15');
assert(ex15 && ex15.floor === 1 && ex15.sets === 3 && ex15.repMin === 6 && ex15.repMax === 8 && ex15.restSec === 120 && ex15.inc === 5 && env0.getState().exTargets3M.EX15 === 100,
  'EX15 Barbell Squat (Có giá đỡ) must be Floor 1, 3 sets × 6-8 reps, 120s rest, +5kg step, 100kg 3M target');

const ex16 = env0.EXERCISES.find((e) => e.id === 'EX16');
assert(ex16 && ex16.floor === 1 && ex16.sets === 2 && ex16.wUnit === 'kg/tay' && ex16.inc === 2.5 && env0.getState().todaySession.EX16.weight === 10,
  'EX16 Seated Dumbbell Shoulder Press must be Floor 1, 2 sets, kg/tay, +2.5kg step, default 10kg/tay');

const ex17 = env0.EXERCISES.find((e) => e.id === 'EX17');
assert(ex17 && ex17.floor === 2 && ex17.sets === 3 && ex17.inc === 5 && env0.getState().todaySession.EX17.weight === 40 && env0.getState().exTargets3M.EX17 === 75,
  'EX17 Barbell Bench Press must be Floor 2, 3 sets, +5kg step, default 40kg (with 20kg bar), 75kg 3M target');

const ex14 = env0.EXERCISES.find((e) => e.id === 'EX14');
assert(ex14 && ex14.floor === 1 && ex14.unit === 'giây' && ex14.repMax === 45,
  'EX14 Farmer Hold must be configured on Floor 1 with 45 giây target');

const ex22 = env0.EXERCISES.find((e) => e.id === 'EX22');
assert(ex22 && ex22.floor === 1 && ex22.isCardio === true && ex22.sets === 1 && ex22.repMax === 15 && ex22.unit === 'phút' && ex22.wUnit === 'km/h',
  'EX22 Treadmill Walk must be configured on Floor 1 with 1 set × 15 phút, km/h unit');

const defaultRoutine = env0.getTodayExercises();
assert(defaultRoutine.length === 6, `Expected 6 exercises in Nền Compound (5 Compound + 15p Treadmill), got ${defaultRoutine.length}`);
assert(defaultRoutine.some((e) => e.id === 'EX08'), 'Default routine must include EX08 Yellow Incline Press');
assert(defaultRoutine.some((e) => e.id === 'EX03'), 'Default routine MUST include EX03 Lat Pulldown');
assert(defaultRoutine.some((e) => e.id === 'EX15'), 'Default routine must include EX15 Barbell Squat (Có giá đỡ)');
assert(defaultRoutine.some((e) => e.id === 'EX09'), 'Default routine must include EX09 Seated Row');
assert(defaultRoutine.some((e) => e.id === 'EX16'), 'Default routine must include EX16 Seated Dumbbell Shoulder Press');
assert(!defaultRoutine.some((e) => e.id === 'EX11') && !defaultRoutine.some((e) => e.id === 'EX12') && !defaultRoutine.some((e) => e.id === 'EX10') && !defaultRoutine.some((e) => e.id === 'EX14'),
  'Phase-1 Cut default Nền Compound routine must defer small isolation/accessory lifts until 63kg target');
assert(defaultRoutine[defaultRoutine.length - 1].id === 'EX22', 'Default routine must finish with EX22 Treadmill Walk 15p on Floor 1');
const totalDefaultSets = defaultRoutine.reduce((sum, e) => sum + env0.getTargetSetsCount(e), 0);
assert(totalDefaultSets === 13, `Expected 13 sets in Nền Compound, got ${totalDefaultSets}`);

// Ensure EVERY workout mode & variant flows monotonically Floor 2 -> Floor 1 AND always includes mandatory EX03 Lat Pulldown + EX22 Treadmill 15p
['ESSENTIAL_7', 'WORKOUT_A', 'WORKOUT_B', 'STRONGLIFTS'].forEach((mode) => {
  env0.setWorkoutMode(mode);
  const variants = mode === 'STRONGLIFTS' ? ['A', 'B'] : ['DEFAULT'];
  variants.forEach((v) => {
    if (mode === 'STRONGLIFTS') env0.setStrongLiftsVariant(v);
    const list = env0.getTodayExercises();
    assert(list.some(e => e.id === 'EX03'), `Mandatory EX03 Lat Pulldown missing in ${mode}/${v}`);
    assert(list.some(e => e.id === 'EX22'), `Mandatory EX22 Treadmill Walk 15p missing in ${mode}/${v}`);
    for (let i = 1; i < list.length; i++) {
      assert(list[i].floor <= list[i - 1].floor,
        `Broken floor sequence in ${mode}/${v}: ${list[i - 1].id} (F${list[i - 1].floor}) -> ${list[i].id} (F${list[i].floor})`);
    }
  });
});

// Verify Authentic Mehdi StrongLifts 5×5 + Mandatory Lat Pulldown & 15p Treadmill Walk
env0.setWorkoutMode('STRONGLIFTS');
env0.setStrongLiftsVariant('A');
const slAList = env0.getTodayExercises();
const slATotalSets = slAList.reduce((sum, e) => sum + env0.getTargetSetsCount(e), 0);
assert(slAList.length === 5 && slATotalSets === 18 && slAList[0].id === 'EX17' && slAList[1].id === 'EX15' && slAList[2].id === 'EX19' && slAList[3].id === 'EX03' && slAList[4].id === 'EX22',
  `Expected StrongLifts A = [EX17, EX15, EX19, EX03, EX22] (5 exercises / 18 sets), got [${slAList.map(e => e.id).join(', ')}] / ${slATotalSets} sets`);
assert(env0.getTargetRestSec(slAList[0]) === 180, 'StrongLifts 5×5 must use 180s (3 min) canonical rest timer');
const slAHtml = env0.renderTodayTab();
assert(slAHtml.includes('SL 5×5') && slAHtml.includes('Buổi A (5×5)') && slAHtml.includes('Barbell Row (Kéo tạ đòn)') && slAHtml.includes('Lat Pulldown (Kéo xô máy)') && slAHtml.includes('Đi Bộ Trên Máy (15 Phút)') && slAHtml.includes('Hiệp 5') && slAHtml.includes('5 lần (Nặng)'),
  'StrongLifts A must render SL 5×5 segmented button, Barbell Row, mandatory Lat Pulldown, 15p Treadmill Walk, and Hiệp 5');

env0.setStrongLiftsVariant('B');
const slBList = env0.getTodayExercises();
const slBTotalSets = slBList.reduce((sum, e) => sum + env0.getTargetSetsCount(e), 0);
const ex21Def = env0.EXERCISES.find(e => e.id === 'EX21');
assert(slBList.length === 5 && slBTotalSets === 14 && slBList[0].id === 'EX15' && slBList[1].id === 'EX20' && slBList[2].id === 'EX21' && slBList[3].id === 'EX03' && slBList[4].id === 'EX22' && env0.getTargetSetsCount(ex21Def) === 1,
  `Expected StrongLifts B = [EX15, EX20, EX21, EX03, EX22] (5 exercises / 14 sets, Deadlift 1×5), got [${slBList.map(e => e.id).join(', ')}] / ${slBTotalSets} sets`);
const slBHtml = env0.renderTodayTab();
assert(slBHtml.includes('Overhead Press (Đứng đẩy vai)') && slBHtml.includes('Barbell Deadlift (Kéo sàn 1×5)') && slBHtml.includes('SL 1×5'),
  'StrongLifts B must render Overhead Press 5×5 and Barbell Deadlift 1×5 cards');

// Verify 5th-set completion (index 4), auto-stop timer, 5/5/5/5/5 linear progression (+5kg), and A -> B auto-alternation
const envSlRun = createAppEnv({});
envSlRun.loadState();
envSlRun.getState().logs = envSlRun.getState().logs.filter(l => l.date !== todayStr);
envSlRun.setWorkoutMode('STRONGLIFTS');
assert(envSlRun.getState().slVariant === 'A', 'First StrongLifts session must default to Variant A');
envSlRun.startExerciseTimer('EX15');
envSlRun.getState().todaySession.EX15.startedAt = Date.now() - 600 * 1000;
for (let sIdx = 0; sIdx < 5; sIdx++) {
  envSlRun.toggleSetDone('EX15', sIdx);
  if (sIdx < 4) {
    assert(envSlRun.getState().todaySession.EX15.endedAt === null, `5×5 timer must stay running after Set ${sIdx + 1}`);
  }
}
assert(envSlRun.getState().todaySession.EX15.endedAt !== null, '5×5 timer must auto-stop upon completing Set 5 (index 4)');
const slSqLog = envSlRun.getState().logs.find(l => l.date === todayStr && l.exercise.includes('Barbell Squat'));
assert(slSqLog && slSqLog.reps === 25 && slSqLog.nextWeight === 55 && slSqLog.note.includes('Hiệp: 5/5/5/5/5') && slSqLog.workout.includes('StrongLifts 5×5 A'),
  `Expected 5×5 Squat log with 25 reps, nextWeight=55kg, Hiệp: 5/5/5/5/5, got ${JSON.stringify(slSqLog)}`);

// Simulate next training day: must auto-recommend Variant B and step Squat weight to 55kg!
const yest = new Date(now.getTime() - 86400 * 1000);
slSqLog.date = `${String(yest.getDate()).padStart(2, '0')}/${String(yest.getMonth() + 1).padStart(2, '0')}/${yest.getFullYear()}`;
envSlRun.getState().userManuallySelectedSlVariant = false;
assert(envSlRun.getRecommendedSlVariant() === 'B', 'After StrongLifts 5×5 A on a past date, app must recommend Variant B');
const nextSqStats = envSlRun.getExerciseStats(envSlRun.EXERCISES.find(e => e.id === 'EX15'), { excludeToday: true });
assert(nextSqStats.recWeight === 55, `Expected StrongLifts linear progression to step Squat 50kg -> 55kg after 5/5/5/5/5, got ${nextSqStats.recWeight}`);

env0.setWorkoutMode('WORKOUT_A');
assert(env0.getTodayExercises()[0].id === 'EX17', 'WORKOUT_A must open with EX17 Barbell Bench Press on Floor 2');

env0.setWorkoutMode('ESSENTIAL_7');
assert(env0.getTodayExercises()[0].id === 'EX08' && !env0.getTodayExercises().some(e => e.id === 'EX17'),
  'Default 8 Bài Chuẩn must retain EX08 Yellow Incline Press without EX17');

Object.entries(env0.REAL_GYM_PHOTOS).forEach(([exId, photos]) => {
  photos.forEach((p) => {
    const imgPath = path.join(root, p.src);
    assert(fs.existsSync(imgPath), `Missing real gym photo for ${exId}: ${p.src}`);
  });
});

// Test B: Rescue checked sets from v21 localStorage into state.logs automatically
const v21Draft = {
  workoutMode: 'ESSENTIAL_7',
  exTargets3M: { EX01: 200 },
  todaySession: {
    EX08: { weight: 65, sets: [{ reps: 10, done: true }, { reps: 10, done: true }, { reps: 10, done: true }], rir: '1–2 RIR' },
    EX01: { weight: 165, sets: [{ reps: 10, done: true }, { reps: 10, done: true }, { reps: 8, done: false }], rir: '1–2 RIR' }
  }
};
const env1 = createAppEnv({ HA_GYM_PRO_STATE_V2: JSON.stringify(v21Draft) });
env1.loadState();
const rescuedRows = env1.getState().logs.filter((l) => l.date === todayStr);
assert(rescuedRows.some(l => l.exercise.includes('Incline Chest Press')) && rescuedRows.some(l => l.exercise.includes('Leg Press')),
  `Expected rescued EX08 & EX01 rows for ${todayStr}`);
assert(env1.getState().exTargets3M.EX01 === 120 && env1.getState().exTargets3M.EX08 === 40,
  'Cached EX01 200kg target must auto-migrate to 120 kg/bên and EX08 to 40 kg/bên');
assert(env1.getState().todaySession.EX08.weight === 32.5 && env1.getState().todaySession.EX01.weight === 82.5,
  `Pre-v40 2-side session weights (65 / 165) must auto-halve to 32.5 / 82.5 kg/bên, got ${env1.getState().todaySession.EX08.weight} / ${env1.getState().todaySession.EX01.weight}`);

const todayHtml = env1.renderTodayTab();
assert(/Hôm nay: Đã lưu \d+ bài ✓/.test(todayHtml), 'Today tab must display live saved counter');
assert(todayHtml.includes('Trước: 32.5 kg/bên') && todayHtml.includes('Lắp mỗi bên: bánh 20 + 10 + 2.5'),
  'Today tab must display 32.5 kg/bên baseline and exact per-side plate breakdown on EX08');
assert(todayHtml.includes('Đòn 20kg + Lắp 15 kg/bên'),
  'Barbell cards (EX15 Squat 50kg) must display Đòn 20kg + Lắp 15 kg/bên plate breakdown');
assert(todayHtml.includes('Nền Compound') && todayHtml.includes('COMPOUND'), 'Today tab must render Nền Compound button and COMPOUND tags');
assert(todayHtml.includes('Barbell Squat (Có giá đỡ)'), 'Today tab must render Barbell Squat (Có giá đỡ) card');
assert(todayHtml.includes('Ngồi/Nằm Đẩy Ngực Ghế Vàng') && todayHtml.includes('t2_incline_press.jpg'),
  'Today tab must display EX08 Yellow Bench Press with inline t2_incline_press.jpg thumbnail');
assert(todayHtml.includes('Ngồi Đẩy Tạ Đơn Qua Vai') && todayHtml.includes('sessionTimerBtn') && todayHtml.includes('Bắt đầu buổi'),
  'Today tab must render EX16 Seated Dumbbell Shoulder Press and top Session Stopwatch button');
assert(todayHtml.includes('<span class="weight-unit">kg/tay</span>'),
  'Dumbbell cards must explicitly display kg/tay unit');
assert(!todayHtml.includes('Đi bộ máy 15p'), 'Top addon strip must hide duplicate Đi bộ máy 15p pill when EX22 card is active');
assert(todayHtml.includes('Lat Pulldown (Kéo xô máy)') && todayHtml.includes('Đi Bộ Trên Máy (15 Phút)') && todayHtml.includes('15 phút liên tục') && todayHtml.includes('15p'),
  'Today tab must render mandatory Lat Pulldown card and 15-minute Treadmill Walk card with 15p countdown pill');

// Verify small-muscle exercises (Lateral Raise + Farmer Hold) remain intact in WORKOUT_B
env1.setWorkoutMode('WORKOUT_B');
const workoutBHtml = env1.renderTodayTab();
assert(workoutBHtml.includes('Lateral Raise') && workoutBHtml.includes('Farmer Hold') && !workoutBHtml.includes('Xách tạ 45s'),
  'WORKOUT_B must retain Lateral Raise and Farmer Hold card while hiding duplicate Xách tạ 45s pill');
env1.setWorkoutMode('ESSENTIAL_7');

const progressHtml = env1.renderProgressTab();
assert(progressHtml.includes('Nền Compound'), 'Progress tab must label Nền Compound sessions accurately');

// Test B2: Checking EX22 Treadmill Walk 15p auto-credits 900s (15p), ~100+ kcal, and 0kg lifting volume
env1.toggleSetDone('EX22', 0);
const ex22Log = env1.getState().logs.find(l => l.date === todayStr && l.exercise.includes('Treadmill Walk'));
assert(ex22Log && ex22Log.reps === 15 && ex22Log.durationSec === 900 && ex22Log.kcal >= 95 && ex22Log.volume === 0,
  `Expected EX22 15p walk log with 900s duration, >=95 kcal, 0kg lifting volume, got ${JSON.stringify(ex22Log)}`);

// Test C: Restore checkmarks if today's workout was already saved to logs earlier (supports both legacy 2-side & new Mỗi bên logs)
const savedLogs = [
  ...env1.getState().logs.filter((l) => !(l.date === todayStr && l.exercise.includes('Incline Chest Press'))),
  {
    date: todayStr,
    week: 6,
    workout: '6 Bài Nền Compound (13 Hiệp)',
    exercise: 'Incline Chest Press - Ghế nghiêng đẩy ngực trên máy',
    weight: 32.5,
    reps: 30,
    volume: 1950,
    rir: '1–2 RIR',
    nextWeight: 35,
    note: 'Hiệp: 10/10/10 · Mỗi bên · 5p15s · 44 kcal',
    isLocal: true
  }
];
const env2 = createAppEnv({ HA_GYM_PRO_STATE_V2: JSON.stringify({ workoutMode: 'ESSENTIAL_7', logs: savedLogs, todaySession: {} }) });
env2.loadState();
assert(env2.getState().todaySession.EX08.sets[0].done === true && env2.getState().todaySession.EX08.weight === 32.5,
  `Failed to restore green checkmarks & 32.5 kg/bên weight (without double-halving!) from saved today logs, got ${env2.getState().todaySession.EX08.weight}`);
assert(env2.getState().todaySession.EX08.durationSec === 315,
  'Failed to hydrate 5p15s (315s) exercise duration from Sheet log note');

// Test D: Live toggleSetDone auto-saves & unticking removes auto-synced row
const env3 = createAppEnv({});
env3.loadState();
env3.getState().logs = env3.getState().logs.filter((l) => l.date !== todayStr);
Object.values(env3.getState().todaySession).forEach((s) => {
  if (s && Array.isArray(s.sets)) s.sets.forEach((st) => { st.done = false; });
  if (s) { s.startedAt = null; s.endedAt = null; s.durationSec = 0; s.autoStarted = false; }
});
env3.toggleSetDone('EX11', 0);
assert(env3.getState().logs.filter((l) => l.date === todayStr).length === 1, 'toggleSetDone must auto-save immediately');
env3.toggleSetDone('EX11', 0);
assert(env3.getState().logs.filter((l) => l.date === todayStr).length === 0, 'Unticking all sets must remove auto-synced row');
assert(env3.getState().todaySession.EX11.startedAt === null, 'Unticking accidental auto-started set must reset timer cleanly');

// Test D2: Session Stopwatch + Per-Exercise Start -> Final Set Auto-Stop Duration & Honest MET Calorie Cap
const env4 = createAppEnv({});
env4.loadState();
env4.toggleSessionTimer();
assert(env4.getState().sessionTimer.running === true && env4.renderTodayTab().includes('Tạm dừng'),
  'toggleSessionTimer must start global session stopwatch');
env4.getState().sessionTimer.startedAt = Date.now() - 125 * 1000;
assert(env4.getSessionTimerSec() >= 124 && env4.getSessionTimerSec() <= 127,
  `Expected ~125s on global session stopwatch, got ${env4.getSessionTimerSec()}`);
env4.toggleSessionTimer();
assert(env4.getState().sessionTimer.running === false && env4.getState().sessionTimer.elapsedSec >= 124,
  'Pausing global session stopwatch must preserve elapsed seconds');
env4.resetSessionTimer();
assert(env4.getSessionTimerSec() === 0 && !env4.getState().sessionTimer.running,
  'resetSessionTimer must zero out session stopwatch cleanly');

env4.startExerciseTimer('EX16'); // 2-set Seated Dumbbell Shoulder Press (auto-starts session timer too)
assert(env4.getState().sessionTimer.running === true, 'Starting an exercise must auto-start session stopwatch if idle');
assert(env4.getState().todaySession.EX16.startedAt > 0 && env4.getState().todaySession.EX16.endedAt === null,
  'startExerciseTimer must start live stopwatch');
assert(env4.renderTodayTab().includes('ex-timer-pill running'), 'Running exercise must render live orange stopwatch pill');

// Backdate startedAt by 240s (4 minutes) and complete Set 1 (still 1 set remaining -> keep running)
env4.getState().todaySession.EX16.startedAt = Date.now() - 240 * 1000;
env4.toggleSetDone('EX16', 0);
assert(env4.getState().todaySession.EX16.endedAt === null, 'Stopwatch must keep running until final set is checked');

// Complete Final Set (Set 2 of 2) -> must auto-stop & persist duration + kcal into logs
env4.toggleSetDone('EX16', 1);
const ex16Sess = env4.getState().todaySession.EX16;
assert(ex16Sess.endedAt !== null && ex16Sess.durationSec >= 239 && ex16Sess.durationSec <= 242,
  `Expected auto-stopped duration ~240s on final set, got ${ex16Sess.durationSec}`);
const ex16Log = env4.getState().logs.find((l) => l.date === todayStr && l.exercise.includes('Dumbbell Shoulder Press'));
assert(ex16Log && ex16Log.note.includes('4p') && ex16Log.note.includes('kcal') && ex16Log.kcal > 8,
  `Expected logged note with duration & kcal, got: ${ex16Log && ex16Log.note}`);

// Physiological anti-inflation cap check: 30-min phone call (1800s) must cap at 2 sets * 210s = 420s
const ex16Def = env4.EXERCISES.find((e) => e.id === 'EX16');
const cal7Min = env4.getExerciseCalorieInfo(ex16Def, 10, ex16Sess.sets, 2, 74, { durationSec: 420 });
const cal30Min = env4.getExerciseCalorieInfo(ex16Def, 10, ex16Sess.sets, 2, 74, { durationSec: 1800 });
assert(cal30Min.burnedKcal === cal7Min.burnedKcal,
  `Anti-inflation MET cap failed: 30min=${cal30Min.burnedKcal} vs 7min=${cal7Min.burnedKcal}`);

// Test E: Google Apps Script upsert simulation (no duplicate rows on repeated auto-sync)
const gsSrc = fs.readFileSync(path.join(root, 'google-apps-script.gs'), 'utf8');
const sheetRows = [
  ['Ngày tập', 'Tuần', 'Buổi tập', 'Bài tập', 'Tạ (kg)', 'Số Reps', 'Tổng Volume (kg)', 'RIR', 'Tạ đề xuất (kg)', 'Ghi chú'],
  ['26/10/2026', 6, 'Workout B', 'Leg Press - Đạp đùi', 160, 8, 1280, '1 - 2 RIR', 165, '']
];
const gsSandbox = {
  LockService: {
    getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} })
  },
  SpreadsheetApp: {
    openById: () => ({
      getSheetByName: () => ({
        getDataRange: () => ({
          getDisplayValues: () => sheetRows.map((r) => r.map((c) => String(c).replace(/^'/, '')))
        }),
        getRange: (row1, col1, numR, numC) => ({
          setValues: (vals) => { sheetRows[row1 - 1] = vals[0]; }
        }),
        appendRow: (vals) => { sheetRows.push(vals); },
        getLastRow: () => sheetRows.length
      })
    })
  },
  ContentService: {
    MimeType: { JSON: 'JSON' },
    createTextOutput: (txt) => ({ setMimeType: () => txt })
  }
};
vm.createContext(gsSandbox);
vm.runInContext(gsSrc, gsSandbox);

gsSandbox.doPost({ postData: { contents: JSON.stringify({ action: 'upsertWorkout', rows: [{ date: '11/11/2026', week: 6, workout: '7 Bài Chuẩn', exercise: 'Leg Press - Đạp đùi', weight: 165, reps: 10, volume: 1650, rir: '1–2 RIR', nextWeight: 165, note: 'Hiệp: 10' }] }) } });
gsSandbox.doPost({ postData: { contents: JSON.stringify({ action: 'upsertWorkout', rows: [{ date: '11/11/2026', week: 6, workout: '7 Bài Chuẩn', exercise: 'Leg Press - Đạp đùi', weight: 165, reps: 30, volume: 4950, rir: '1–2 RIR', nextWeight: 170, note: 'Hiệp: 10/10/10' }] }) } });

assert(sheetRows.length === 3, `Expected 3 rows after upsert (no duplicates), got ${sheetRows.length}`);
assert(sheetRows[2][5] === 30 && sheetRows[2][0] === "'11/11/2026", 'Upsert failed to update reps in place or preserve string date');

// Test F: Age-40 Golden Ratio Body Blueprint (1m63), Live Slider, Circumference Measurement & Apps Script Body Upsert
const envBp = createAppEnv({}, {
  bmWeight: '',
  bmWaist: '85.5',
  bmShoulder: '113.5',
  bmChest: '99',
  bmForearm: '30.5',
  bmArm: '35',
  bmThigh: '57',
  bmBf: '22',
  bmNote: 'Đo sáng'
});
envBp.loadState();
const profBefore = envBp.getCurrentBodyProfile();
assert(profBefore.weight === 70 && profBefore.measured.weight === true && profBefore.measured.waist === false,
  `Initial profile must mark weight=70kg (06/12/2026) and unmeasured waist=false, got weight=${profBefore.weight}`);

// Verify anti-revert: even if cached localStorage had 8 old rows ending at 71.0kg, loadState upgrades to 70.0kg
const staleBodyDraft = {
  body: Array.from({ length: 8 }, (_, idx) => ({ date: `0${idx + 1}/11/2026`, weight: 71.0, waist: '', forearm: '' }))
};
const envAntiRevert = createAppEnv({ HA_GYM_PRO_STATE_V2: JSON.stringify(staleBodyDraft) });
envAntiRevert.loadState();
assert(envAntiRevert.getCurrentBodyProfile().weight === 70,
  `Anti-revert body merge failed: expected 70kg over stale 71kg cache, got ${envAntiRevert.getCurrentBodyProfile().weight}`);

const cardioHtmlBefore = envBp.renderCardioBodyTab();
assert(cardioHtmlBefore.includes('CHUẨN FORM TRƯỚC 40 TUỔI · NAM 1M63') && cardioHtmlBefore.includes('id="bpSvg"') && cardioHtmlBefore.includes('Chặng 1') && cardioHtmlBefore.includes('Chặng 3'),
  'Mục tiêu tab must render interactive Age-40 Golden Ratio SVG blueprint and 3-Stage Roadmap');
assert(cardioHtmlBefore.includes('Ước tính') && cardioHtmlBefore.includes('1.57×'),
  'Unmeasured circumferences must explicitly render Ước tính badge alongside 1.57× Adonis target');

// Live slider update at 50% (lerp between 70.0kg and 63.0kg = 66.5kg)
envBp.onBlueprintSlide(50);
assert(envBp.domElements().bpStageBadge.textContent.includes('50% · 66.5kg'),
  `Expected live slider 50% · 66.5kg, got: ${envBp.domElements().bpStageBadge.textContent}`);

// Submit tape measurements (even when leaving weight blank -> must inherit 70kg & flip badges to ✓ Đã đo)
envBp.submitBodyMeasurement();
const profAfter = envBp.getCurrentBodyProfile();
assert(profAfter.measured.waist === true && profAfter.waist === 85.5 && profAfter.measured.shoulder === true && profAfter.shoulder === 113.5 && profAfter.measuredCount === 7,
  `Expected all 7 body metrics marked measured after submitBodyMeasurement, got count=${profAfter.measuredCount}`);
const latestSavedBody = envBp.getState().body[envBp.getState().body.length - 1];
assert(latestSavedBody.note.includes('Vai: 113.5cm'), `Expected Vai persisted into Sheet note, got: ${latestSavedBody.note}`);

// Apps Script appendBody same-day upsert test
const bodySheetRows = [
  ['Ngày đo', 'Cân nặng', 'Eo', 'Ngực', 'Bắp tay', 'Cẳng tay', 'Đùi', '% Mỡ', 'Ghi chú'],
  ['06/11/2026', 74, '', '', '', '', '', '', '']
];
const gsBodySandbox = {
  LockService: {
    getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} })
  },
  SpreadsheetApp: {
    openById: () => ({
      getSheetByName: () => ({
        getDataRange: () => ({
          getDisplayValues: () => bodySheetRows.map((r) => r.map((c) => String(c).replace(/^'/, '')))
        }),
        getRange: (row1) => ({
          setValues: (vals) => { bodySheetRows[row1 - 1] = vals[0]; }
        }),
        appendRow: (vals) => { bodySheetRows.push(vals); }
      })
    })
  },
  ContentService: {
    MimeType: { JSON: 'JSON' },
    createTextOutput: (txt) => ({ setMimeType: () => txt })
  }
};
vm.createContext(gsBodySandbox);
vm.runInContext(gsSrc, gsBodySandbox);
gsBodySandbox.doPost({ postData: { contents: JSON.stringify({ action: 'appendBody', data: { date: '15/11/2026', weight: 73.5, waist: '85', note: 'Vai: 113.5cm' } }) } });
gsBodySandbox.doPost({ postData: { contents: JSON.stringify({ action: 'appendBody', data: { date: '15/11/2026', weight: 73.5, forearm: '30.5', note: 'Vai: 113.5cm' } }) } });
assert(bodySheetRows.length === 3 && bodySheetRows[2][2] === '85' && bodySheetRows[2][5] === '30.5',
  `Expected appendBody same-day merge into 1 row, got length=${bodySheetRows.length}: ${JSON.stringify(bodySheetRows[2])}`);

// Test G: Weekly Discipline Streak Engine (Min 3 Sessions/Week × Min 3 Exercises/Session)
const mkSessionLogs = (dateStr, count) => {
  const names = [
    'Leg Press - Đạp đùi',
    'Incline Chest Press - Ghế nghiêng đẩy ngực trên máy',
    'Lat Pulldown - Kéo xô rộng tay',
    'Machine Shoulder Press - Đẩy vai máy'
  ];
  return names.slice(0, count).map((ex) => ({
    date: dateStr,
    week: 8,
    workout: '9 Bài Chuẩn (22 Hiệp)',
    exercise: ex,
    weight: 60,
    reps: 30,
    volume: 1800
  }));
};

const envSt = createAppEnv({});
envSt.loadState();

// G1 & G2: Partial day (<3 COMPOUND lifts) OR isolation-only day (4 non-compound lifts) must NOT count as a valid session!
envSt.getState().logs = mkSessionLogs('11/11/2026', 2); // Wed 11/11/2026 (2 compound exercises)
const stPartial = envSt.calculateStreakStats('11/11/2026');
assert(stPartial.todayCompoundCount === 2 && stPartial.todayIsValid === false && stPartial.thisWeek.validSessions === 0,
  `Anti-cheat failed: 2 compound exercises should NOT count as valid session (${JSON.stringify(stPartial.thisWeek)})`);

// G1b: 4 isolation/cardio exercises (0 Compound) + 2 Compound = 6 exercises total, STILL invalid (<3 Compound)!
envSt.getState().logs = [
  { date: '11/11/2026', week: 8, workout: 'Workout B', exercise: 'Hammer Curl - Cuộn tay trước búa', weight: 25, reps: 24, volume: 600 },
  { date: '11/11/2026', week: 8, workout: 'Workout B', exercise: 'Ab Crunch Machine - Gập bụng với máy', weight: 45, reps: 24, volume: 1080 },
  { date: '11/11/2026', week: 8, workout: 'Workout B', exercise: 'Lateral Raise - Nâng vai ngang', weight: 5, reps: 24, volume: 120 },
  { date: '11/11/2026', week: 8, workout: 'Workout B', exercise: 'Treadmill Walk - Đi bộ trên máy', weight: 5, reps: 15, volume: 0 },
  ...mkSessionLogs('11/11/2026', 2)
];
const stIsoOnly = envSt.calculateStreakStats('11/11/2026');
assert(stIsoOnly.todayExCount === 6 && stIsoOnly.todayCompoundCount === 2 && stIsoOnly.todayIsValid === false && stIsoOnly.thisWeek.validSessions === 0,
  `Compound anti-cheat failed: 4 isolation + 2 compound must NOT qualify as valid session (${JSON.stringify(stIsoOnly)})`);

envSt.getState().logs = mkSessionLogs('11/11/2026', 3); // 3 distinct compound exercises
const stValid1 = envSt.calculateStreakStats('11/11/2026');
assert(stValid1.todayCompoundCount === 3 && stValid1.todayIsValid === true && stValid1.thisWeek.validSessions === 1,
  `3 distinct compound exercises must count as 1 valid session, got ${stValid1.thisWeek.validSessions}`);

// G3 & G4: Multi-week consecutive streak (Week -1 qualified + Week 0 in progress -> LOCKED at 3/3)
envSt.getState().logs = [
  ...mkSessionLogs('02/11/2026', 3), // Mon W-1
  ...mkSessionLogs('04/11/2026', 3), // Wed W-1
  ...mkSessionLogs('06/11/2026', 3), // Fri W-1 -> W-1 qualified (3/3)
  ...mkSessionLogs('11/11/2026', 3)  // Wed W0 (1/3 so far)
];
const stPending = envSt.calculateStreakStats('11/11/2026');
assert(stPending.currentStreakWeeks === 1 && stPending.streakState === 'ACTIVE_PENDING',
  `Expected ACTIVE_PENDING 1-week streak mid-week, got state=${stPending.streakState}, weeks=${stPending.currentStreakWeeks}`);

// Sunday 15/11/2026 with only 1/3 sessions -> mathematically impossible to reach 3/3 -> BROKEN_THIS_WEEK
const stSunBroken = envSt.calculateStreakStats('15/11/2026');
assert(!stSunBroken.canStillQualifyThisWeek && stSunBroken.currentStreakWeeks === 0 && stSunBroken.streakState === 'BROKEN_THIS_WEEK',
  `Sunday with 1/3 sessions must report BROKEN_THIS_WEEK & 0 active streak, got ${stSunBroken.streakState}/${stSunBroken.currentStreakWeeks}`);

// Sunday 15/11/2026 with 2/3 sessions completed earlier in the week & 0 today -> URGENT (can still save today!)
envSt.getState().logs.push(...mkSessionLogs('13/11/2026', 3)); // Fri W0 -> now 2/3
const stSunUrgent = envSt.calculateStreakStats('15/11/2026');
assert(stSunUrgent.canStillQualifyThisWeek && stSunUrgent.currentStreakWeeks === 1 && stSunUrgent.streakState === 'URGENT',
  `Sunday with 2/3 sessions must report URGENT & keep 1-week streak alive, got ${stSunUrgent.streakState}/${stSunUrgent.currentStreakWeeks}`);

// Complete Sunday session -> 3/3 -> LOCKED 2 consecutive weeks!
envSt.getState().logs.push(...mkSessionLogs('15/11/2026', 3)); // Sun W0 -> 3/3
const stLocked2 = envSt.calculateStreakStats('15/11/2026');
assert(stLocked2.currentStreakWeeks === 2 && stLocked2.bestStreakWeeks === 2 && stLocked2.streakState === 'LOCKED',
  `Expected LOCKED 2-week streak after 3/3 in W0, got ${stLocked2.streakState}/${stLocked2.currentStreakWeeks}`);

// G5: Skipped empty week in between must reset consecutive count
envSt.getState().logs = [
  ...mkSessionLogs('19/10/2026', 3),
  ...mkSessionLogs('21/10/2026', 3),
  ...mkSessionLogs('23/10/2026', 3), // Qualified week in Oct, then skipped week of 26/10 & 02/11
  ...mkSessionLogs('09/11/2026', 3),
  ...mkSessionLogs('11/11/2026', 3),
  ...mkSessionLogs('13/11/2026', 3)  // Qualified W0
];
const stGap = envSt.calculateStreakStats('15/11/2026');
assert(stGap.currentStreakWeeks === 1 && stGap.bestStreakWeeks === 1,
  `Skipped weeks must break streak (expected 1, got current=${stGap.currentStreakWeeks}, best=${stGap.bestStreakWeeks})`);

// G6: UI rendering across all 3 main tabs + Streak Sheet
const todayStreakHtml = envSt.renderTodayTab();
const progStreakHtml = envSt.renderProgressTab();
const cardioStreakHtml = envSt.renderCardioBodyTab();
assert(todayStreakHtml.includes('af-streak-card') && todayStreakHtml.includes('openStreakSheet()'),
  'Today tab must render clickable Streak banner');
assert(progStreakHtml.includes('STREAK LIÊN TỤC · TỐI THIỂU 3 BUỔI × 3 COMPOUND/TUẦN') && progStreakHtml.includes('✓ Tính Streak'),
  'Progress tab must render 8-week Compound Streak card and ✓ Tính Streak session badges');
assert(cardioStreakHtml.includes('Chuỗi Streak kỷ luật tuần'),
  'Mục tiêu tab must render Chuỗi Streak kỷ luật tuần row');
envSt.openStreakSheet();
assert(envSt.domElements().sheetBody.innerHTML.includes('Quy tắc khóa Streak'),
  'openStreakSheet() must populate Streak rules & daily breakdown into sheetBody');

// Test H: Dedicated Forearm Tab (5 exercises, 4 anatomical zones, monotonic F2 -> F1, live checkmarks & quick cm save)
assert(htmlSrc.includes('data-tab="forearms"') && htmlSrc.includes('<span>Cẳng tay</span>'),
  'index.html bottom navigation must include dedicated Cẳng tay tab');
const envFa = createAppEnv({}, { faQuickInput: '31.2' });
envFa.loadState();
assert(envFa.FOREARM_EX_IDS.length === 5 && envFa.FOREARM_EX_IDS.includes('EX18'),
  'FOREARM_EX_IDS must contain all 5 forearm exercises including EX18 Dead Hang');
for (let i = 1; i < envFa.FOREARM_EX_IDS.length; i++) {
  const prevEx = envFa.EXERCISES.find(e => e.id === envFa.FOREARM_EX_IDS[i - 1]);
  const curEx = envFa.EXERCISES.find(e => e.id === envFa.FOREARM_EX_IDS[i]);
  assert(curEx.floor <= prevEx.floor, `Forearm tab broken floor order: ${prevEx.id} -> ${curEx.id}`);
}
envFa.switchTab('forearms');
const faHtmlBefore = envFa.renderForearmTab();
assert(faHtmlBefore.includes('CHUYÊN ĐỀ CẲNG TAY THÉP') && faHtmlBefore.includes('Dead Hang (Đu xà giữ tĩnh)') && faHtmlBefore.includes('Reverse Wrist Curl') && faHtmlBefore.includes('60s'),
  'Forearm tab must render 4-zone header, Reverse Wrist Curl, and Dead Hang with 60s timer');
envFa.toggleSetDone('EX06', 0);
const faHtmlAfterSet = envFa.renderForearmTab();
assert(faHtmlAfterSet.includes('Độ phủ 4 mặt cẳng tay') && envFa.calculateEnergyStats().setsBurnedKcal > 0,
  'Checking extra forearm set (EX06) in Forearm tab must credit burned kcal & zone coverage');
envFa.saveQuickForearmCm();
const profFa = envFa.getCurrentBodyProfile();
assert(profFa.measured.forearm === true && profFa.forearm === 31.2,
  `Expected quick forearm save to set measured=true & 31.2cm, got ${profFa.forearm}`);

console.log(`[PASS] All Hà Gym v${appSwVer} invariants verified (Auto-Save, Rescue, Hydrate, Upsert, Photos, Age-40 Blueprint, Streak, Forearm Tab, Authentic StrongLifts 5×5).`);
