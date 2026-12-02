(() => {
  'use strict';

  const canvas = document.getElementById('pongCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: false });
  const W = 800, H = 450, PADDLE_W = 13, PADDLE_H = 86, BALL_R = 8;
  const $ = id => document.getElementById(id);
  const playerScoreNode = $('pongPlayerScore'), computerScoreNode = $('pongComputerScore');
  const statusNode = $('pongStatus'), pauseButton = $('pongPause');
  const difficultyNode = $('pongDifficulty');
  const touchButtons = [...document.querySelectorAll('[data-pong-control]')];
  const held = new Set();
  const settings = {
    easy: { aiSpeed: 270, deadZone: 46, reaction: .64 },
    normal: { aiSpeed: 365, deadZone: 26, reaction: .78 },
    hard: { aiSpeed: 475, deadZone: 10, reaction: .91 }
  };
  let playerY = (H - PADDLE_H) / 2, computerY = playerY;
  let ball = { x: W / 2, y: H / 2, vx: 300, vy: 90, speed: 315 };
  let playerScore = 0, computerScore = 0, active = false, started = false;
  let running = false, paused = false, finished = false, frame = 0, lastTime = 0, exitCallback = null, pixelRatio = 1;

  function updateScore() {
    playerScoreNode.textContent = String(playerScore);
    computerScoreNode.textContent = String(computerScore);
  }
  function currentSettings() { return settings[difficultyNode.value] || settings.normal; }
  function resizeCanvas() {
    const width = Math.max(1, canvas.clientWidth || W);
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(width * H / W * pixelRatio);
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    draw();
  }
  function serve(direction = Math.random() < .5 ? -1 : 1) {
    const angle = (Math.random() * .74 - .37);
    ball = { x: W / 2, y: H / 2, speed: 315, vx: Math.cos(angle) * 315 * direction, vy: Math.sin(angle) * 315 };
  }
  function reset(startImmediately = false) {
    playerScore = 0; computerScore = 0;
    playerY = computerY = (H - PADDLE_H) / 2;
    started = startImmediately; running = startImmediately; paused = false; finished = false;
    lastTime = 0; serve(); updateScore(); updateControls();
    statusNode.textContent = startImmediately ? '¡A jugar! Primero en llegar a 10 puntos gana.' : 'Pulsa INICIAR para jugar.';
    draw();
  }
  function updateControls() {
    $('pongStart').disabled = running;
    pauseButton.disabled = !started || finished;
    pauseButton.textContent = paused ? 'REANUDAR' : 'PAUSAR';
  }
  function movePaddle(y, delta) { return Math.max(PADDLE_H / 2 + 8, Math.min(H - PADDLE_H / 2 - 8, y + delta)); }
  function pointScored(playerWonPoint) {
    if (playerWonPoint) playerScore++; else computerScore++;
    updateScore();
    if (playerScore >= 10 || computerScore >= 10) {
      running = false; paused = false; finished = true;
      statusNode.textContent = playerScore >= 10 ? '¡Ganaste la partida!' : 'La computadora ganó. Inténtalo otra vez.';
      updateControls(); draw(); return;
    }
    statusNode.textContent = playerWonPoint ? '¡Punto para ti!' : 'Punto para la computadora.';
    serve(playerWonPoint ? 1 : -1);
  }
  function collidePaddle(paddleX, paddleY, direction) {
    const overlapsX = ball.x + BALL_R >= paddleX && ball.x - BALL_R <= paddleX + PADDLE_W;
    if (!overlapsX || ball.y + BALL_R < paddleY || ball.y - BALL_R > paddleY + PADDLE_H) return false;
    const impact = Math.max(-1, Math.min(1, (ball.y - (paddleY + PADDLE_H / 2)) / (PADDLE_H / 2)));
    const angle = impact * (Math.PI / 3);
    ball.speed = Math.min(760, ball.speed * 1.045 + 4);
    ball.vx = Math.cos(angle) * ball.speed * direction;
    ball.vy = Math.sin(angle) * ball.speed;
    ball.x = direction < 0 ? paddleX + PADDLE_W + BALL_R : paddleX - BALL_R;
    return true;
  }
  function update(delta) {
    const { aiSpeed, deadZone, reaction } = currentSettings();
    let movement = 0;
    if (held.has('up')) movement--;
    if (held.has('down')) movement++;
    playerY = movePaddle(playerY, movement * 420 * delta);
    const target = ball.vx > 0 ? ball.y - PADDLE_H / 2 : H / 2 - PADDLE_H / 2;
    const difference = target - computerY;
    if (Math.abs(difference) > deadZone) {
      const step = Math.sign(difference) * Math.min(Math.abs(difference) * reaction, aiSpeed * delta);
      computerY = Math.max(8, Math.min(H - PADDLE_H - 8, computerY + step));
    }
    ball.x += ball.vx * delta;
    ball.y += ball.vy * delta;
    if (ball.y - BALL_R <= 8) { ball.y = 8 + BALL_R; ball.vy = Math.abs(ball.vy); }
    if (ball.y + BALL_R >= H - 8) { ball.y = H - 8 - BALL_R; ball.vy = -Math.abs(ball.vy); }
    if (ball.vx < 0) collidePaddle(27, playerY, 1);
    else collidePaddle(W - 27 - PADDLE_W, computerY, -1);
    if (ball.x + BALL_R < 0) pointScored(false);
    else if (ball.x - BALL_R > W) pointScored(true);
  }
  function drawCourt() {
    ctx.fillStyle = '#07111d'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#18354a'; ctx.lineWidth = 2; ctx.strokeRect(8, 8, W - 16, H - 16);
    ctx.setLineDash([12, 14]); ctx.strokeStyle = '#31546b'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(W / 2, 12); ctx.lineTo(W / 2, H - 12); ctx.stroke(); ctx.setLineDash([]);
  }
  function drawOverlay(title, subtitle) {
    ctx.fillStyle = '#030a11c9'; ctx.fillRect(8, 8, W - 16, H - 16);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#42e9d1'; ctx.shadowBlur = 20; ctx.fillStyle = '#e6fffb';
    ctx.font = '800 40px system-ui,sans-serif'; ctx.fillText(title, W / 2, H / 2 - 20);
    ctx.shadowBlur = 0; ctx.fillStyle = '#a7c3d0'; ctx.font = '16px system-ui,sans-serif'; ctx.fillText(subtitle, W / 2, H / 2 + 24);
  }
  function draw() {
    if (!ctx) return;
    drawCourt();
    ctx.shadowColor = '#41f4d4'; ctx.shadowBlur = 15; ctx.fillStyle = '#58f5db';
    ctx.fillRect(27, playerY, PADDLE_W, PADDLE_H);
    ctx.shadowColor = '#ffcf72'; ctx.fillStyle = '#ffcf72';
    ctx.fillRect(W - 27 - PADDLE_W, computerY, PADDLE_W, PADDLE_H);
    ctx.shadowColor = '#ffffff'; ctx.shadowBlur = 18; ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
    if (!started && !finished) drawOverlay('PONG', 'Pulsa INICIAR · W/S o ↑/↓ para mover');
    else if (paused) drawOverlay('PAUSA', 'Pulsa REANUDAR o ESPACIO para continuar');
    else if (finished) drawOverlay(playerScore >= 10 ? '¡GANASTE!' : 'FIN DEL JUEGO', 'Pulsa REINICIAR para otra partida');
  }
  function loop(time) {
    if (!active) return;
    const delta = lastTime ? Math.min(.034, (time - lastTime) / 1000) : 0;
    lastTime = time;
    if (running && !paused) update(delta);
    draw(); frame = requestAnimationFrame(loop);
  }
  function start() {
    if (finished || !started) reset(true);
    else if (paused) { paused = false; running = true; statusNode.textContent = 'Partida reanudada.'; }
    updateControls(); draw();
  }
  function togglePause() {
    if (!started || finished) return;
    paused = !paused; running = !paused;
    statusNode.textContent = paused ? 'Partida pausada.' : 'Partida reanudada.';
    updateControls(); draw();
  }
  function onKeyDown(event) {
    if (!active) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target?.tagName)) return;
    const key = event.key.toLowerCase();
    if (key === 'w' || key === 'arrowup') { held.add('up'); event.preventDefault(); }
    else if (key === 's' || key === 'arrowdown') { held.add('down'); event.preventDefault(); }
    else if (event.code === 'Space') { event.preventDefault(); togglePause(); }
    else if (key === 'enter' && (!started || finished)) { event.preventDefault(); start(); }
  }
  function onKeyUp(event) {
    const key = event.key.toLowerCase();
    if (key === 'w' || key === 'arrowup') held.delete('up');
    if (key === 's' || key === 'arrowdown') held.delete('down');
  }
  function bindTouch() {
    touchButtons.forEach(button => {
      const direction = button.dataset.pongControl;
      const release = event => { event.preventDefault(); held.delete(direction); button.classList.remove('active'); };
      button.addEventListener('pointerdown', event => {
        event.preventDefault(); held.add(direction); button.classList.add('active'); button.setPointerCapture?.(event.pointerId);
      });
      button.addEventListener('pointerup', release);
      button.addEventListener('pointercancel', release);
      button.addEventListener('lostpointercapture', release);
    });
  }
  function enter(onExit) {
    active = true; exitCallback = onExit; lastTime = 0; resizeCanvas();
    if (!frame) frame = requestAnimationFrame(loop);
  }
  function leave() {
    active = false; running = false; held.clear(); lastTime = 0;
    if (frame) cancelAnimationFrame(frame); frame = 0;
    touchButtons.forEach(button => button.classList.remove('active'));
  }
  function exit() { const callback = exitCallback; leave(); exitCallback = null; callback?.(); }

  $('pongStart').addEventListener('click', start);
  pauseButton.addEventListener('click', togglePause);
  $('pongRestart').addEventListener('click', () => reset(true));
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', () => held.clear());
  window.addEventListener('resize', () => { if (active) resizeCanvas(); });
  bindTouch(); reset(false);
  window.AgendaPong = { enter, leave, exit };
})();
