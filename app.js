// Toddler Chess Slide — gameplay and interaction logic
// Piece artwork and level data are loaded from piece-data.js.

// -----------------------------------------------------------------------------
// 1. Piece data import
// -----------------------------------------------------------------------------
// Piece configuration and SVG artwork live in piece-data.js.
const { LEVELS, ART, PAWN, BLACK } = window.CHESS_SLIDE_DATA;

// -----------------------------------------------------------------------------
// 2. Board configuration and DOM references
// -----------------------------------------------------------------------------

const BOARD = {
  size: 8,
  squareSize: 100,
  viewBoxSize: 828,
  viewBoxOffset: 14,
  pieceGrabRadius: 150,
  resetHoldMs: 1500,
  nextChallengeDelayMs: 1800,
  pawnResetDelayMs: 1000,
};

const PIECE_DIRECTIONS = {
  straight: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  diagonal: [[1, 1], [-1, 1], [1, -1], [-1, -1]],
};
PIECE_DIRECTIONS.all = PIECE_DIRECTIONS.straight.concat(PIECE_DIRECTIONS.diagonal);

const dom = {
  board: document.getElementById('board'),
  stars: document.getElementById('stars'),
  pieceButtons: [...document.querySelectorAll('[data-piece]')],
  modeButton: document.getElementById('mode'),
  modeLabel: document.getElementById('mode-label'),
  resetButton: document.getElementById('reset'),
};

// -----------------------------------------------------------------------------
// 3. Game state
// -----------------------------------------------------------------------------

function createProgressState(selectedPiece = 'R') {
  return {
    selectedPiece,
    levelIndex: { R: 0, B: 0, Q: 0, K: 0, N: 0, P: 0 },
    lastPosition: {},
    currentChallenge: {},
    lastDirection: {},
    stars: 0,
  };
}

let progress = createProgressState();

// Short-lived interaction state is kept separate from saved progress.
const interaction = {
  isHeld: false,
  rawDistance: 0,
  displayDistance: 0,
  routePoints: [],
  segmentLengths: [],
  routeLength: 0,
  freeSquare: null,
  freeMoveStartSquare: null,
  freeDragPosition: null,
  isDirectDragging: false,
  isComplete: false,
  activePointer: null,
  audioContext: null,
  nextChallengeTimer: null,
  pawnResetTimer: null,
  isPawnResetPending: false,
  resetHoldTimer: null,
  isKnightHopping: false,
  hasEnPassantVictim: false,
};

// -----------------------------------------------------------------------------
// 4. Small reusable helpers
// -----------------------------------------------------------------------------

const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const sameSquare = (a, b) => String(a) === String(b);
const isOnBoard = ([column, row]) =>
  column >= 0 && column < BOARD.size && row >= 0 && row < BOARD.size;

function squareCenter([column, row]) {
  return [
    column * BOARD.squareSize + BOARD.squareSize / 2,
    row * BOARD.squareSize + BOARD.squareSize / 2,
  ];
}

function createStarMarkup(x, y, extraAttributes = '') {
  return `
    <g transform="translate(${x} ${y})">
      <path ${extraAttributes}
        d="M0-34 10-11 35-9 16 8 22 33 0 19-22 33-16 8-35-9-10-11Z"
        fill="var(--star)"
        stroke="#a86b00"
        stroke-width="4"
        stroke-linejoin="round" />
    </g>`;
}

function getCurrentChallenge() {
  return progress.currentChallenge[progress.selectedPiece];
}

function getPointAtDistance(distance) {
  const isPastFirstSegment = distance > interaction.segmentLengths[1];
  const segmentIndex = isPastFirstSegment && interaction.routePoints.length > 2 ? 1 : 0;
  const startDistance = interaction.segmentLengths[segmentIndex];
  const endDistance = interaction.segmentLengths[segmentIndex + 1];
  const fraction = (distance - startDistance) / (endDistance - startDistance);
  const start = interaction.routePoints[segmentIndex];
  const end = interaction.routePoints[segmentIndex + 1];

  return [0, 1].map(axis => start[axis] + (end[axis] - start[axis]) * fraction);
}

function isFreeMovementMode() {
  return currentGuidanceMode !== GUIDANCE_MODES.GUIDE;
}

function getCurrentPiecePosition() {
  if (interaction.isDirectDragging && interaction.freeDragPosition) {
    return [interaction.freeDragPosition.x, interaction.freeDragPosition.y];
  }

  if (isFreeMovementMode() && interaction.freeSquare) {
    return squareCenter(interaction.freeSquare);
  }

  return getPointAtDistance(interaction.displayDistance);
}

function getCurrentPieceSquare() {
  if (isFreeMovementMode() && interaction.freeSquare) {
    const hintOrigin = interaction.isHeld && interaction.freeMoveStartSquare
      ? interaction.freeMoveStartSquare
      : interaction.freeSquare;
    return hintOrigin.slice();
  }

  const [x, y] = getPointAtDistance(interaction.displayDistance);
  return [
    clamp(Math.round((x - BOARD.squareSize / 2) / BOARD.squareSize), 0, 7),
    clamp(Math.round((y - BOARD.squareSize / 2) / BOARD.squareSize), 0, 7),
  ];
}

function getBoardScale() {
  return BOARD.viewBoxSize / dom.board.getBoundingClientRect().width;
}

function getBoardCoordinates(clientX, clientY) {
  const bounds = dom.board.getBoundingClientRect();
  const scale = BOARD.viewBoxSize / bounds.width;

  return {
    x: (clientX - bounds.left) * scale - BOARD.viewBoxOffset,
    y: (clientY - bounds.top) * scale - BOARD.viewBoxOffset,
  };
}

function getDraggedPiecePosition(pointer, clientX, clientY) {
  const boardPointer = getBoardCoordinates(clientX, clientY);
  return {
    x: boardPointer.x + pointer.grabOffsetX,
    y: boardPointer.y + pointer.grabOffsetY,
  };
}

function getSquareAtPosition(position) {
  return [
    Math.floor(position.x / BOARD.squareSize),
    Math.floor(position.y / BOARD.squareSize),
  ];
}

// -----------------------------------------------------------------------------
// 5. Challenge generation
// -----------------------------------------------------------------------------

function createPawnChallenge() {
  let [column, row] = progress.lastPosition.P || [0, 0];

  // A promoted pawn starts a fresh lesson from a new file.
  if (row === 0) {
    column = randomInt(0, 7);
    row = 6;
  }

  const direction = column === 0
    ? 1
    : column === 7
      ? -1
      : Math.random() < 0.5 ? -1 : 1;

  // Occasionally introduce the en-passant capture lesson.
  if (row === 3 && Math.random() < 0.5) {
    return {
      points: [[column, row], [column + direction, 2]],
      enPassantSquare: [column + direction, 3],
      capturesOnLanding: false,
    };
  }

  const roll = Math.random();
  if (roll < (row === 6 ? 0.3 : row === 1 ? 0.4 : 0.35)) {
    return {
      points: [[column, row], [column + direction, row - 1]],
      capturesOnLanding: true,
    };
  }

  const distance = row === 6 && roll < 0.7 ? 2 : 1;
  return {
    points: [[column, row], [column, row - distance]],
    capturesOnLanding: false,
  };
}

function getChallengeLegs(piece, level) {
  const legs = [];

  for (let index = 2; index < level.length; index += 2) {
    const vector = [
      level[index] - level[index - 2],
      level[index + 1] - level[index - 1],
    ];
    legs.push(piece === 'N' ? vector : vector.map(Math.sign));
  }

  return legs;
}

function createPathFromDirection(start, legs, direction, distance) {
  return legs.reduce((path, leg) => {
    const previous = path[path.length - 1];
    const next = previous.map((coordinate, axis) =>
      coordinate + leg[axis] * direction[axis] * distance);
    return path.concat([next]);
  }, [start]);
}

function pathFitsOnBoard(path) {
  return path.every(isOnBoard);
}

function chooseChallengeDirection(piece, legs, pathForDirection, slider) {
  const directions = PIECE_DIRECTIONS.diagonal;
  const validDirections = directions.filter(direction =>
    pathFitsOnBoard(pathForDirection(direction, slider ? 3 : 1))
  );

  const previousDirection = progress.lastDirection[piece];
  const turningDirections = validDirections.filter(direction =>
    previousDirection &&
    legs[0][0] * direction[0] * previousDirection[1] !==
      legs[0][1] * direction[1] * previousDirection[0]
  );

  let candidates = slider && turningDirections.length && Math.random() < 0.8
    ? turningDirections
    : validDirections;

  // Knights are more likely to land near the middle of the board.
  if (piece === 'N') {
    candidates = candidates.flatMap(direction => {
      const endpoint = pathForDirection(direction, 1).at(-1);
      const weight = Math.round(
        5.5 - Math.max(...endpoint.map(coordinate => Math.abs(coordinate - 3.5)))
      );
      return Array(weight).fill(direction);
    });
  }

  const direction = candidates.length
    ? candidates[randomInt(0, candidates.length - 1)]
    : directions.find(candidate => pathFitsOnBoard(pathForDirection(candidate, 1)));

  progress.lastDirection[piece] = legs[0].map((value, axis) => value * direction[axis]);
  return direction;
}

function chooseChallengeDistance(direction, pathForDirection, slider) {
  if (!slider || Math.random() < 0.1) return 1;

  // Longer slider runs are deliberately favoured over one-square runs.
  const weightedDistances = [];
  for (let distance = 2; pathFitsOnBoard(pathForDirection(direction, distance)); distance += 1) {
    for (let weight = 0; weight < distance; weight += 1) {
      weightedDistances.push(distance);
    }
  }

  return weightedDistances[randomInt(0, weightedDistances.length - 1)];
}

function createPieceChallenge(piece) {
  if (piece === 'P') return createPawnChallenge();

  const level = LEVELS[piece][progress.levelIndex[piece] % LEVELS[piece].length];
  const randomInteriorSquare = () => [randomInt(1, 6), randomInt(1, 6)];
  const start = progress.lastPosition[piece] ||
    (piece === 'B' ? randomInteriorSquare() : level.slice(0, 2));
  const legs = getChallengeLegs(piece, level);
  const pathForDirection = (direction, distance) =>
    createPathFromDirection(start, legs, direction, distance);
  const isSlider = piece !== 'N' && piece !== 'K';

  const direction = chooseChallengeDirection(piece, legs, pathForDirection, isSlider);
  const distance = chooseChallengeDistance(direction, pathForDirection, isSlider);

  return {
    points: pathForDirection(direction, distance),
    hasKnightObstacle: piece === 'N' && Math.random() < 0.5,
  };
}

function getOrCreateCurrentChallenge() {
  const piece = progress.selectedPiece;
  if (!progress.currentChallenge[piece]) {
    progress.currentChallenge[piece] = createPieceChallenge(piece);
  }
  return progress.currentChallenge[piece];
}

// -----------------------------------------------------------------------------
// 6. SVG board rendering
// -----------------------------------------------------------------------------

function createBoardSquaresMarkup() {
  let markup = `
    <rect x="-14" y="-14" width="828" height="828"
      rx="28" fill="var(--frame)" />`;

  for (let row = 0; row < BOARD.size; row += 1) {
    for (let column = 0; column < BOARD.size; column += 1) {
      const shade = (row + column) % 2 ? 'dark' : 'light';
      markup += `
        <rect x="${column * BOARD.squareSize}" y="${row * BOARD.squareSize}"
          width="${BOARD.squareSize}" height="${BOARD.squareSize}"
          fill="var(--${shade})" />`;
    }
  }

  return markup;
}

function createRouteMarkup() {
  const pathData = `M${interaction.routePoints.join('L')}`;
  const routePath = (colour, width) => `
    <path d="${pathData}" fill="none" stroke="${colour}"
      stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" />`;

  return `
    <mask id="route-rim" maskUnits="userSpaceOnUse"
      x="-14" y="-14" width="828" height="828">
      ${routePath('#fff', 116)}
      ${routePath('#000', 104)}
    </mask>
    <rect class="guide" x="-14" y="-14" width="828" height="828"
      fill="var(--groove)" mask="url(#route-rim)" />
    <g class="guide" opacity=".35">
      ${routePath('var(--groove)', 104)}
    </g>`;
}

function createDirectionArrowsMarkup() {
  let markup = '<g id="arrows" class="guide" display="none">';
  const arrowPath = 'M-9-17 9 0-9 17';

  for (let distance = 90, index = 0;
    distance <= interaction.routeLength - 80;
    distance += 55, index += 1) {
    const segmentIndex = distance > interaction.segmentLengths[1] &&
      interaction.routePoints.length > 2 ? 1 : 0;
    const start = interaction.routePoints[segmentIndex];
    const end = interaction.routePoints[segmentIndex + 1];
    const angle = Math.atan2(end[1] - start[1], end[0] - start[0]) * 180 / Math.PI;
    const [x, y] = getPointAtDistance(distance);

    markup += `
      <g transform="translate(${x} ${y}) rotate(${angle})">
        <g class="arrow" style="animation-delay:${index * 0.15}s"
          fill="none" stroke-linecap="round" stroke-linejoin="round">
          <path d="${arrowPath}" stroke="var(--groove)" stroke-width="17" />
          <path d="${arrowPath}" stroke="#fff" stroke-width="8" />
        </g>
      </g>`;
  }

  return `${markup}</g>`;
}

function createChallengeObjectsMarkup(challenge) {
  let markup = '<g id="dots" fill="#14532d" opacity=".6"></g>';

  // Half the time, the knight hops over a pawn on the first leg.
  if (challenge.hasKnightObstacle) {
    markup += `<g transform="translate(${getPointAtDistance(100)})">${PAWN}</g>`;
  }

  if (challenge.enPassantSquare) {
    markup += `
      <g id="victim" transform="translate(${squareCenter(challenge.enPassantSquare)})">
        <g class="ep">${BLACK}</g>
      </g>`;
  }

  return markup;
}

function createGoalMarkup(challenge) {
  const endpoint = squareCenter(challenge.points.at(-1));
  const goal = challenge.capturesOnLanding
    ? `<g transform="translate(${endpoint})">${BLACK}</g>`
    : createStarMarkup(...endpoint);

  return `<g id="goal">${goal}</g>`;
}

function createMovingPieceMarkup() {
  return `
    <g id="piece">
      <g id="ring" class="guide">
        <circle class="ring" r="55" fill="none"
          stroke="#1776e0" stroke-width="7" />
      </g>
      ${ART[progress.selectedPiece]}
    </g>`;
}

function createBoardMarkup(challenge) {
  return [
    createBoardSquaresMarkup(),
    createRouteMarkup(),
    createDirectionArrowsMarkup(),
    createChallengeObjectsMarkup(challenge),
    createGoalMarkup(challenge),
    createMovingPieceMarkup(),
  ].join('');
}

function renderScore() {
  const count = progress.stars;
  const tenStar = `
    <svg class="ten" viewBox="-40 -40 80 80" aria-hidden="true">
      <path d="M0-34 10-11 35-9 16 8 22 33 0 19-22 33-16 8-35-9-10-11Z"
        fill="#ffcc1f" stroke="#d6249f" stroke-width="8" stroke-linejoin="round" />
      <circle r="8" fill="#fff" />
    </svg>`;

  dom.stars.innerHTML = `
    <div class="tens">${tenStar.repeat(Math.floor(count / 10))}</div>
    <div class="low">
      <div class="ones">${'<span>★</span>'.repeat(count % 10)}</div>
      <b>${count}</b>
    </div>`;
}

function renderPieceSelection() {
  dom.pieceButtons.forEach(button => {
    button.setAttribute('aria-pressed', button.dataset.piece === progress.selectedPiece);
  });
}

function renderNewChallenge() {
  const challenge = getOrCreateCurrentChallenge();

  interaction.isHeld = false;
  interaction.isComplete = false;
  interaction.rawDistance = 0;
  interaction.displayDistance = 0;
  interaction.routePoints = challenge.points.map(squareCenter);
  interaction.segmentLengths = [0];
  interaction.isKnightHopping = Boolean(challenge.hasKnightObstacle);
  interaction.hasEnPassantVictim = Boolean(challenge.enPassantSquare);

  for (let index = 1; index < interaction.routePoints.length; index += 1) {
    const [previousX, previousY] = interaction.routePoints[index - 1];
    const [nextX, nextY] = interaction.routePoints[index];
    const segmentLength = Math.hypot(nextX - previousX, nextY - previousY);
    interaction.segmentLengths.push(
      interaction.segmentLengths[index - 1] + segmentLength
    );
  }

  interaction.routeLength = interaction.segmentLengths.at(-1);
  interaction.freeSquare = challenge.points[0].slice();
  interaction.freeMoveStartSquare = null;
  interaction.freeDragPosition = null;
  interaction.isDirectDragging = false;
  dom.board.innerHTML = createBoardMarkup(challenge);

  updatePiecePosition();
  renderPieceSelection();
  renderMoveHints();
  renderScore();
}

// -----------------------------------------------------------------------------
// 7. Legal move generation and hints
// -----------------------------------------------------------------------------

// Movement-legal destinations for this single-piece teaching board.
// This intentionally models piece movement and blockers, not check, turns, or castling.
function getLegalPieceMoves(piece, currentSquare, challenge) {
  const [column, row] = currentSquare;
  const moves = [];
  const captures = [];
  const challengeTarget = challenge.points.at(-1);
  const friendlyObstacle = challenge.hasKnightObstacle
    ? challenge.points[0].map((coordinate, axis) =>
      coordinate + Math.sign(challenge.points[1][axis] - coordinate)
    )
    : null;
  const enemySquares = [];

  // The lesson target is always a terminal capture square for non-pawns.
  // Treating it as occupied stops sliders offering extra squares beyond the
  // star (or captured piece), even when the target is visually a star. Pawns
  // are special: a straight-ahead star is still a legal forward move, not a
  // blocked square, so only their actual capture lessons use this blocker.
  if (piece !== 'P' || challenge.capturesOnLanding) {
    enemySquares.push(challengeTarget);
  }
  if (challenge.enPassantSquare) enemySquares.push(challenge.enPassantSquare);

  const isFriendlyOccupied = square => sameSquare(square, friendlyObstacle);
  const getEnemyAt = square => enemySquares.find(enemy => sameSquare(enemy, square));
  const addDestination = (square, isCapture = false) => {
    if (!isOnBoard(square) || isFriendlyOccupied(square)) return;
    if (!moves.some(move => sameSquare(move, square))) moves.push(square);
    if (isCapture && !captures.some(capture => sameSquare(capture, square))) {
      captures.push(square);
    }
  };

  if (piece === 'R' || piece === 'B' || piece === 'Q') {
    const directions = piece === 'R'
      ? PIECE_DIRECTIONS.straight
      : piece === 'B'
        ? PIECE_DIRECTIONS.diagonal
        : PIECE_DIRECTIONS.all;

    for (const [deltaColumn, deltaRow] of directions) {
      for (let distance = 1; ; distance += 1) {
        const square = [
          column + deltaColumn * distance,
          row + deltaRow * distance,
        ];
        if (!isOnBoard(square) || isFriendlyOccupied(square)) break;

        const enemy = getEnemyAt(square);
        addDestination(square, Boolean(enemy));
        if (enemy) break;
      }
    }
  }

  if (piece === 'K') {
    PIECE_DIRECTIONS.all.forEach(([deltaColumn, deltaRow]) => {
      const square = [column + deltaColumn, row + deltaRow];
      addDestination(square, Boolean(getEnemyAt(square)));
    });
  }

  if (piece === 'N') {
    [[1, 2], [2, 1]].forEach(([columnJump, rowJump]) => {
      PIECE_DIRECTIONS.diagonal.forEach(([columnSign, rowSign]) => {
        const square = [
          column + columnSign * columnJump,
          row + rowSign * rowJump,
        ];
        addDestination(square, Boolean(getEnemyAt(square)));
      });
    });
  }

  if (piece === 'P') {
    // Pawns move forward one square, or two from their starting rank.
    const oneStep = [column, row - 1];
    const twoStep = [column, row - 2];
    const oneStepOccupied = isFriendlyOccupied(oneStep) || Boolean(getEnemyAt(oneStep));

    if (isOnBoard(oneStep) && !oneStepOccupied) {
      addDestination(oneStep);
      if (row === 6 && isOnBoard(twoStep) &&
        !isFriendlyOccupied(twoStep) && !getEnemyAt(twoStep)) {
        addDestination(twoStep);
      }
    }

    // A pawn may capture diagonally only when an enemy pawn is present,
    // including the en-passant landing square for this lesson.
    for (const deltaColumn of [-1, 1]) {
      const square = [column + deltaColumn, row - 1];
      const enemy = getEnemyAt(square);
      const isEnPassantLanding = Boolean(
        challenge.enPassantSquare &&
        sameSquare(square, challenge.points.at(-1)) &&
        challenge.enPassantSquare[1] === row
      );
      if (enemy || isEnPassantLanding) addDestination(square, true);
    }
  }

  // Keep the lesson's endpoint visually distinguished as a capture-style target,
  // even when it is a star rather than an occupied square.
  if (isOnBoard(challengeTarget) &&
    !captures.some(square => sameSquare(square, challengeTarget))) {
    captures.push(challengeTarget);
  }

  return { moves, captures };
}

function createMoveMarkerMarkup(square, isCapture = false) {
  const [x, y] = squareCenter(square);
  return isCapture
    ? `<circle cx="${x}" cy="${y}" r="44" fill="none" stroke="#14532d" stroke-width="9" />`
    : `<circle cx="${x}" cy="${y}" r="15" />`;
}

function renderMoveHints() {
  const challenge = getCurrentChallenge();
  const markerGroup = dom.board.querySelector('#dots');
  if (!challenge || !markerGroup) return;

  const currentSquare = getCurrentPieceSquare();
  const { moves, captures } = getLegalPieceMoves(
    progress.selectedPiece,
    currentSquare,
    challenge
  );

  const ordinaryMoves = moves
    .filter(square => !captures.some(capture => sameSquare(capture, square)))
    .map(square => createMoveMarkerMarkup(square))
    .join('');
  const captureMoves = captures.map(square =>
    createMoveMarkerMarkup(square, true)
  ).join('');

  markerGroup.innerHTML = ordinaryMoves + captureMoves;
}

// -----------------------------------------------------------------------------
// 8. Piece movement and challenge completion
// -----------------------------------------------------------------------------

function updatePiecePosition() {
  const arrows = dom.board.querySelector('#arrows');
  const dots = dom.board.querySelector('#dots');
  const ring = dom.board.querySelector('#ring');
  const piece = dom.board.querySelector('#piece');

  arrows?.setAttribute('display', interaction.isHeld ? 'inline' : 'none');
  dots?.setAttribute('display', interaction.isHeld ? 'inline' : 'none');
  ring?.setAttribute('display', interaction.isHeld || interaction.isComplete ? 'none' : 'inline');

  const hop = !isFreeMovementMode() && interaction.isKnightHopping
    ? 1 + 0.45 * Math.max(0, 1 - Math.abs(interaction.displayDistance - 100) / 90)
    : 1;
  const scale = hop * (interaction.isHeld ? 1.25 : 1);

  piece?.setAttribute(
    'transform',
    `translate(${getCurrentPiecePosition()}) scale(${scale})`
  );
}

function tryMoveFreePieceTo(square, originSquare = null) {
  if (!square || !isOnBoard(square) || interaction.isComplete) return false;

  const currentSquare = originSquare ||
    interaction.freeMoveStartSquare ||
    interaction.freeSquare ||
    getCurrentChallenge().points[0];
  if (sameSquare(currentSquare, square)) {
    interaction.freeSquare = square.slice();
    updatePiecePosition();
    renderMoveHints();
    return true;
  }

  const challenge = getCurrentChallenge();
  const { moves } = getLegalPieceMoves(
    progress.selectedPiece,
    currentSquare,
    challenge
  );
  const isLegalDestination = moves.some(move => sameSquare(move, square));
  if (!isLegalDestination) return false;

  interaction.freeSquare = square.slice();
  updatePiecePosition();
  renderMoveHints();
  return true;
}

function getNearestLegalSquare(originSquare, intendedPosition) {
  const challenge = getCurrentChallenge();
  const { moves } = getLegalPieceMoves(
    progress.selectedPiece,
    originSquare,
    challenge
  );
  const challengeTarget = challenge.points.at(-1);

  // When the target is a legal destination, keep it selected if the finger
  // continues past it along the same line. This prevents a long toddler-sized
  // drag from drifting onto another square beyond the capture/star.
  if (moves.some(square => sameSquare(square, challengeTarget))) {
    const [originX, originY] = squareCenter(originSquare);
    const [targetX, targetY] = squareCenter(challengeTarget);
    const goalX = targetX - originX;
    const goalY = targetY - originY;
    const goalLengthSquared = goalX * goalX + goalY * goalY;

    if (goalLengthSquared > 0) {
      const dragX = intendedPosition.x - originX;
      const dragY = intendedPosition.y - originY;
      const projection = (dragX * goalX + dragY * goalY) / goalLengthSquared;
      const crossProduct = dragX * goalY - dragY * goalX;
      const distanceFromGoalLine = Math.abs(crossProduct) / Math.sqrt(goalLengthSquared);

      if (projection >= 1 && distanceFromGoalLine <= BOARD.squareSize * 0.75) {
        return challengeTarget.slice();
      }
    }
  }

  // Treat the finger as a displacement from the original touch point, not as
  // a square selector. The closest legal destination wins, with the origin
  // included so a short drag does not accidentally move the piece.
  const candidates = [originSquare, ...moves];
  let nearestSquare = originSquare;
  let nearestDistance = Infinity;

  candidates.forEach(square => {
    const [x, y] = squareCenter(square);
    const distance = Math.hypot(
      intendedPosition.x - x,
      intendedPosition.y - y
    );

    if (distance <= nearestDistance) {
      nearestDistance = distance;
      nearestSquare = square;
    }
  });

  return nearestSquare.slice();
}

function updateFreeMovementFromPointer(intendedPosition, originSquare) {
  if (!originSquare) return;
  const targetSquare = getNearestLegalSquare(originSquare, intendedPosition);
  tryMoveFreePieceTo(targetSquare, originSquare);
}

function isPawnCaptureChallenge(challenge) {
  return progress.selectedPiece === 'P' && Boolean(
    challenge.capturesOnLanding || challenge.enPassantSquare
  );
}

function isChallengeTarget(square, challenge) {
  return Boolean(square && sameSquare(square, challenge.points.at(-1)));
}

function cancelPendingPawnReset() {
  if (interaction.pawnResetTimer !== null) {
    clearTimeout(interaction.pawnResetTimer);
    interaction.pawnResetTimer = null;
  }
  interaction.isPawnResetPending = false;
}

function returnPawnToChallengeStart() {
  const challenge = getCurrentChallenge();
  interaction.pawnResetTimer = null;
  interaction.isPawnResetPending = false;
  interaction.freeSquare = challenge.points[0].slice();
  interaction.freeMoveStartSquare = null;
  updatePiecePosition();
  renderMoveHints();
  playTone(220, 0, 0.12);
}

function schedulePawnReturnToStart() {
  cancelPendingPawnReset();
  interaction.isPawnResetPending = true;
  interaction.pawnResetTimer = setTimeout(
    returnPawnToChallengeStart,
    BOARD.pawnResetDelayMs
  );
}

function finishFreeMove(cancelled = false) {
  const startSquare = interaction.freeMoveStartSquare || interaction.freeSquare;
  const endSquare = interaction.freeSquare;
  const challenge = getCurrentChallenge();
  interaction.isHeld = false;
  interaction.freeMoveStartSquare = null;
  interaction.freeDragPosition = null;
  interaction.isDirectDragging = false;

  if (cancelled) {
    interaction.freeSquare = startSquare ? startSquare.slice() : null;
    updatePiecePosition();
    renderMoveHints();
    return;
  }

  if (!startSquare || !endSquare || sameSquare(startSquare, endSquare)) {
    updatePiecePosition();
    renderMoveHints();
    return;
  }

  // A star is earned only when the child reaches the challenge's actual goal.
  // Other legal moves are valid progress and leave the piece where it landed.
  if (isChallengeTarget(endSquare, challenge)) {
    // Remove the held-piece scale before showing the capture celebration.
    updatePiecePosition();
    completeChallenge();
    return;
  }

  updatePiecePosition();
  renderMoveHints();
  playTone(260, 0, 0.08);

  // Pawn capture lessons are intentionally less forgiving: declining the
  // capture/en-passant opportunity briefly shows the chosen square, then resets.
  if (isPawnCaptureChallenge(challenge)) {
    schedulePawnReturnToStart();
  }
}

function updateMovement(deltaX, deltaY) {
  if (interaction.isComplete) return;

  const projectionOnSegment = segmentIndex => {
    const start = interaction.routePoints[segmentIndex];
    const end = interaction.routePoints[segmentIndex + 1];
    const length = interaction.segmentLengths[segmentIndex + 1] -
      interaction.segmentLengths[segmentIndex];

    return (
      deltaX * (end[0] - start[0]) + deltaY * (end[1] - start[1])
    ) / length;
  };

  let segmentIndex = 0;
  if (interaction.routePoints.length > 2) {
    const firstCorner = interaction.segmentLengths[1];
    if (interaction.rawDistance > firstCorner + 0.5) {
      segmentIndex = 1;
    } else if (
      interaction.rawDistance > firstCorner - 0.5 &&
      projectionOnSegment(1) > 0 &&
      projectionOnSegment(1) >= -projectionOnSegment(0)
    ) {
      segmentIndex = 1;
    }
  }

  const projectedDistance = projectionOnSegment(segmentIndex);
  const segmentStart = interaction.segmentLengths[segmentIndex];
  const segmentEnd = interaction.segmentLengths[segmentIndex + 1];

  interaction.rawDistance = clamp(
    interaction.rawDistance + projectedDistance * 1.3,
    segmentStart,
    segmentEnd
  );

  // Snap to the corner while moving around a multi-part route.
  if (
    interaction.routePoints.length > 2 &&
    segmentIndex === 0 &&
    projectedDistance > 0 &&
    interaction.rawDistance > interaction.segmentLengths[1] - 25
  ) {
    interaction.displayDistance = interaction.segmentLengths[1];
  }

  // Show the piece sitting on the goal, but let it be dragged away again.
  const snapThreshold = Math.min(90, interaction.routeLength * 0.35);
  interaction.displayDistance = interaction.rawDistance > interaction.routeLength - snapThreshold
    ? interaction.routeLength
    : interaction.rawDistance;

  updatePiecePosition();
}

function playTone(frequency, delay, duration) {
  const audioContext = interaction.audioContext;
  if (!audioContext) return;

  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  const startTime = audioContext.currentTime + delay;

  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0.15, startTime);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
  oscillator.connect(gain).connect(audioContext.destination);
  oscillator.start(startTime);
  oscillator.stop(startTime + duration);
}

function enableAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    interaction.audioContext ||= new AudioContextClass();
    interaction.audioContext.resume().catch(() => {});
  } catch (error) {
    // Sound is optional; the game should still work if audio is unavailable.
  }
}

function finishMove(cancelled = false) {
  if (interaction.isComplete || !interaction.isHeld) return;
  if (isFreeMovementMode()) {
    finishFreeMove(cancelled);
    return;
  }
  interaction.isHeld = false;

  if (interaction.displayDistance === interaction.routeLength && !cancelled) {
    updatePiecePosition();
    completeChallenge();
    return;
  }

  if (progress.selectedPiece === 'N') {
    // Knights cannot stop between their start and landing squares.
    interaction.displayDistance = 0;
  } else {
    const challenge = getCurrentChallenge();
    const [start, end] = challenge.points;
    const numberOfSquares = Math.max(
      Math.abs(end[0] - start[0]),
      Math.abs(end[1] - start[1])
    );
    const nearestStep = Math.round(
      interaction.displayDistance / interaction.routeLength * numberOfSquares
    );

    interaction.displayDistance =
      Math.min(numberOfSquares - 1, nearestStep) *
      interaction.routeLength / numberOfSquares;
  }

  interaction.rawDistance = interaction.displayDistance;
  updatePiecePosition();
  renderMoveHints();
  playTone(260, 0, 0.08);
}

function completeChallenge() {
  const piece = progress.selectedPiece;
  const challenge = getCurrentChallenge();

  interaction.isComplete = true;
  progress.stars += 1;
  renderScore();

  dom.board.querySelector('#ring')?.setAttribute('display', 'none');
  progress.lastPosition[piece] = challenge.points.at(-1).slice();
  progress.currentChallenge[piece] = null;
  progress.levelIndex[piece] =
    (progress.levelIndex[piece] + 1) % LEVELS[piece].length;

  dom.board.querySelector('#goal')?.remove();
  if (interaction.hasEnPassantVictim) dom.board.querySelector('#victim')?.remove();

  // Show the queen briefly when a pawn reaches the last rank.
  if (piece === 'P' && progress.lastPosition.P[1] === 0) {
    const movingPiece = dom.board.querySelector('#piece');
    if (movingPiece) movingPiece.innerHTML = ART.Q;
  }

  dom.board.insertAdjacentHTML(
    'beforeend',
    `<g transform="translate(400 400) scale(4.5)">${createStarMarkup(0, 0, 'id="win"')}</g>`
  );

  [523, 659, 784, 1047].forEach((frequency, index) => {
    playTone(frequency, index * 0.12, 0.35);
  });

  interaction.nextChallengeTimer = setTimeout(
    renderNewChallenge,
    BOARD.nextChallengeDelayMs
  );
}

// -----------------------------------------------------------------------------
// 9. Pointer and keyboard input
// -----------------------------------------------------------------------------

function handlePointerDown(event) {
  if (interaction.isComplete || interaction.isPawnResetPending || event.target.closest('button')) return;
  enableAudio();

  const boardPointer = getBoardCoordinates(event.clientX, event.clientY);
  const piecePosition = getCurrentPiecePosition();
  const nearPiece =
    Math.abs(boardPointer.x - piecePosition[0]) <= BOARD.pieceGrabRadius &&
    Math.abs(boardPointer.y - piecePosition[1]) <= BOARD.pieceGrabRadius;

  if (!nearPiece) return;

  // A new touch near the piece takes over from an older pointer.
  const isFreeMode = isFreeMovementMode();
  const isDirectDrag = currentGuidanceMode === GUIDANCE_MODES.OFF;
  interaction.freeMoveStartSquare = isFreeMode
    ? interaction.freeSquare.slice()
    : null;
  interaction.isDirectDragging = isDirectDrag;
  interaction.freeDragPosition = isDirectDrag
    ? { x: piecePosition[0], y: piecePosition[1] }
    : null;
  interaction.activePointer = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    startBoardX: boardPointer.x,
    startBoardY: boardPointer.y,
    startSquare: isFreeMode ? interaction.freeMoveStartSquare.slice() : null,
    directDrag: isDirectDrag,
    grabOffsetX: piecePosition[0] - boardPointer.x,
    grabOffsetY: piecePosition[1] - boardPointer.y,
  };
  interaction.isHeld = true;
  updatePiecePosition();
  playTone(330, 0, 0.1);
}

function handlePointerMove(event) {
  const pointer = interaction.activePointer;
  if (!pointer || event.pointerId !== pointer.id) return;

  if (pointer.directDrag) {
    // Off mode follows the finger directly and waits until release to validate
    // the destination square. The grab offset means the piece does not jump
    // so its centre is always free to track the finger naturally.
    interaction.freeDragPosition = getDraggedPiecePosition(
      pointer,
      event.clientX,
      event.clientY
    );
    updatePiecePosition();
  } else if (isFreeMovementMode()) {
    const currentBoardPointer = getBoardCoordinates(event.clientX, event.clientY);
    const startCenter = squareCenter(pointer.startSquare);
    const intendedPosition = {
      x: startCenter[0] + currentBoardPointer.x - pointer.startBoardX,
      y: startCenter[1] + currentBoardPointer.y - pointer.startBoardY,
    };
    updateFreeMovementFromPointer(intendedPosition, pointer.startSquare);
  } else {
    const scale = getBoardScale();
    updateMovement(
      (event.clientX - pointer.x) * scale,
      (event.clientY - pointer.y) * scale
    );
  }

  // Keep the original touch origin for free movement, while Guide mode uses
  // the most recent pointer position to calculate incremental rail movement.
  interaction.activePointer = {
    ...pointer,
    x: event.clientX,
    y: event.clientY,
  };
}

function finishDirectDrag(pointer, event) {
  const startSquare = pointer.startSquare;
  const droppedPosition = getDraggedPiecePosition(
    pointer,
    event.clientX,
    event.clientY
  );
  const droppedSquare = getSquareAtPosition(droppedPosition);

  // Stop drawing at the raw finger position before committing or reverting.
  interaction.freeDragPosition = null;
  interaction.isDirectDragging = false;

  if (
    event.type === 'pointercancel' ||
    !isOnBoard(droppedSquare) ||
    !tryMoveFreePieceTo(droppedSquare, startSquare)
  ) {
    // Invalid destinations return to the last valid square without penalty.
    finishFreeMove(true);
    return;
  }

  // From here the piece has landed on a legal square. The shared completion
  // logic awards a star only for the level's target and preserves pawn rules.
  updatePiecePosition();
  finishFreeMove(false);
}

function handlePointerEnd(event) {
  const pointer = interaction.activePointer;
  if (!pointer || event.pointerId !== pointer.id) return;

  interaction.activePointer = null;

  if (pointer.directDrag) {
    finishDirectDrag(pointer, event);
    return;
  }

  finishMove(event.type === 'pointercancel');
}

function handleBoardKeydown(event) {
  if (interaction.isComplete || interaction.isPawnResetPending) return;

  const directionByKey = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };

  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    finishMove();
    return;
  }

  const direction = directionByKey[event.key];
  if (!direction) return;

  event.preventDefault();
  enableAudio();

  if (isFreeMovementMode()) {
    if (!interaction.isHeld) {
      interaction.freeMoveStartSquare = interaction.freeSquare.slice();
      interaction.isHeld = true;
    }
    const [column, row] = interaction.freeSquare;
    tryMoveFreePieceTo(
      [column + direction[0], row + direction[1]],
      interaction.freeMoveStartSquare
    );
    return;
  }

  interaction.isHeld = true;
  updateMovement(direction[0] * 60, direction[1] * 60);
}

// -----------------------------------------------------------------------------
// 10. Controls and startup
// -----------------------------------------------------------------------------

function cancelNextChallengeTimer() {
  if (interaction.nextChallengeTimer !== null) {
    clearTimeout(interaction.nextChallengeTimer);
    interaction.nextChallengeTimer = null;
  }
}

function selectPiece(piece) {
  cancelNextChallengeTimer();
  cancelPendingPawnReset();
  interaction.activePointer = null;
  interaction.freeMoveStartSquare = null;
  interaction.freeDragPosition = null;
  interaction.isDirectDragging = false;
  progress.selectedPiece = piece;
  renderNewChallenge();
}

function resetProgress() {
  const selectedPiece = progress.selectedPiece;
  cancelNextChallengeTimer();
  cancelPendingPawnReset();
  interaction.activePointer = null;
  interaction.freeMoveStartSquare = null;
  interaction.freeDragPosition = null;
  interaction.isDirectDragging = false;
  progress = createProgressState(selectedPiece);
  renderNewChallenge();
}

function handleResetPointerDown() {
  interaction.resetHoldTimer = setTimeout(
    resetProgress,
    BOARD.resetHoldMs
  );
}

function handleResetPointerEnd() {
  if (interaction.resetHoldTimer !== null) {
    clearTimeout(interaction.resetHoldTimer);
    interaction.resetHoldTimer = null;
  }
}

const GUIDANCE_MODES = Object.freeze({
  GUIDE: 'guide',
  MOVES: 'moves',
  OFF: 'off',
});

const GUIDANCE_MODE_ORDER = [
  GUIDANCE_MODES.GUIDE,
  GUIDANCE_MODES.MOVES,
  GUIDANCE_MODES.OFF,
];

const GUIDANCE_MODE_LABELS = Object.freeze({
  [GUIDANCE_MODES.GUIDE]: 'Guide',
  [GUIDANCE_MODES.MOVES]: 'Moves',
  [GUIDANCE_MODES.OFF]: 'Off',
});

let currentGuidanceMode = GUIDANCE_MODES.GUIDE;

function setGuidanceMode(mode) {
  if (
    !GUIDANCE_MODE_ORDER.includes(mode) ||
    interaction.isHeld ||
    interaction.isPawnResetPending
  ) return;

  const wasFreeMovement = isFreeMovementMode();
  const challenge = getCurrentChallenge();

  if (mode === GUIDANCE_MODES.GUIDE && wasFreeMovement) {
    // Returning to Guide always restarts the current route from its true start.
    interaction.freeSquare = challenge.points[0].slice();
    interaction.freeMoveStartSquare = null;
    interaction.rawDistance = 0;
    interaction.displayDistance = 0;
  } else if (mode !== GUIDANCE_MODES.GUIDE && !wasFreeMovement) {
    // Entering free movement starts from wherever the guided piece was left.
    const [x, y] = getPointAtDistance(interaction.displayDistance);
    interaction.freeSquare = [
      clamp(Math.round((x - BOARD.squareSize / 2) / BOARD.squareSize), 0, 7),
      clamp(Math.round((y - BOARD.squareSize / 2) / BOARD.squareSize), 0, 7),
    ];
    interaction.freeMoveStartSquare = null;
  }

  currentGuidanceMode = mode;
  const isGuideMode = mode === GUIDANCE_MODES.GUIDE;
  const isMovesMode = mode === GUIDANCE_MODES.MOVES;

  // Guide shows the rail; Moves shows destination hints; Off shows neither.
  document.body.classList.toggle('plain', !isGuideMode);
  document.body.classList.toggle('moves', isMovesMode);

  const label = GUIDANCE_MODE_LABELS[mode];
  dom.modeLabel.textContent = label;
  dom.modeButton.dataset.mode = mode;
  dom.modeButton.setAttribute(
    'aria-label',
    `Guidance mode: ${label}. Activate to change mode.`
  );

  if (!interaction.isComplete && interaction.routePoints.length > 1) {
    updatePiecePosition();
    renderMoveHints();
  }
}

function handleModeToggle() {
  if (interaction.isHeld) return;
  const currentIndex = GUIDANCE_MODE_ORDER.indexOf(currentGuidanceMode);
  const nextIndex = (currentIndex + 1) % GUIDANCE_MODE_ORDER.length;
  setGuidanceMode(GUIDANCE_MODE_ORDER[nextIndex]);
}

function initialisePieceButtons() {
  dom.pieceButtons.forEach(button => {
    const piece = button.dataset.piece;
    button.setAttribute('aria-label', button.textContent.trim());
    button.innerHTML = `
      <svg viewBox="-50 -50 100 100" aria-hidden="true">
        ${ART[piece]}
      </svg>`;
    button.addEventListener('click', () => selectPiece(piece));
  });
}

function initialiseInputHandlers() {
  document.addEventListener('pointerdown', handlePointerDown);
  document.addEventListener('pointermove', handlePointerMove);
  document.addEventListener('pointerup', handlePointerEnd);
  document.addEventListener('pointercancel', handlePointerEnd);
  document.addEventListener('contextmenu', event => event.preventDefault());

  dom.board.addEventListener('keydown', handleBoardKeydown);

  dom.resetButton.addEventListener('pointerdown', handleResetPointerDown);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(eventName => {
    dom.resetButton.addEventListener(eventName, handleResetPointerEnd);
  });

  dom.modeButton.addEventListener('click', handleModeToggle);
}

function startGame() {
  setGuidanceMode(GUIDANCE_MODES.GUIDE);
  initialisePieceButtons();
  initialiseInputHandlers();
  renderNewChallenge();
}

startGame();
