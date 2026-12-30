/**
 * Interactive Chessboard UI Component
 * Supports click-to-move, smooth pointer drag-and-drop, board flipping,
 * legal move hints, last-move & check highlights, inline pawn promotion chooser,
 * and right-click tactical square highlights & vector arrows (including knight L-arrows).
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  const ANNOTATION_COLORS = {
    green:  { arrow: 'rgba(34, 197, 94, 0.82)',  solid: 'rgb(34, 197, 94)',  square: 'rgba(34, 197, 94, 0.42)' },
    red:    { arrow: 'rgba(239, 68, 68, 0.84)',  solid: 'rgb(239, 68, 68)',  square: 'rgba(239, 68, 68, 0.45)' },
    blue:   { arrow: 'rgba(59, 130, 246, 0.84)', solid: 'rgb(59, 130, 246)', square: 'rgba(59, 130, 246, 0.44)' },
    amber:  { arrow: 'rgba(245, 158, 11, 0.88)', solid: 'rgb(245, 158, 11)', square: 'rgba(245, 158, 11, 0.46)' },
    engine: { arrow: 'rgba(56, 189, 248, 0.72)', solid: 'rgb(56, 189, 248)', square: 'rgba(56, 189, 248, 0.32)' }
  };

  const PIECE_NAMES = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };

  function escapeBoardHtml(str) {
    if (ChessApp.escapeHtml) return ChessApp.escapeHtml(str);
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pieceMarkup(color, type) {
    if (typeof ChessApp.getPieceUseMarkup === 'function') {
      return ChessApp.getPieceUseMarkup(color, type);
    }
    return ChessApp.getPieceSVG(color, type);
  }

  class ChessBoardUI {
    constructor(options) {
      this.container = options.container;
      this.engine = options.engine;
      this.sound = options.sound;
      this.onMovePlayed = options.onMovePlayed || (() => {});
      this.onAnnotationsChanged = options.onAnnotationsChanged || (() => {});

      this.orientation = 'w'; // 'w' = White at bottom, 'b' = Black at bottom
      this.showCoordinates = true;
      this.showLegalHints = true;
      this.allowedColors = { w: true, b: true };

      this.selectedSq = null;
      this.legalMovesFromSelected = [];
      this.pendingPromotion = null; // { from, to }

      // Tactical annotations & engine best-move arrow
      this.highlightedSquares = new Map(); // sq -> colorKey
      this.arrows = []; // [{ from, to, color }]
      this.previewArrow = null;
      this.engineArrow = null; // { from, to, color: 'engine' } | null
      this.moveBadge = null; // { sq, symbol, color, title } | null
      this.blindfoldConfig = null; // Blindfold Practice overlay config | null

      // Pointer drag state
      this.dragState = null;
      this.rightDragState = null;
      this.touchDrawMode = false;
      this.focusedSq = 52; // e2
      this._globalListeners = [];

      this._buildDOM();
      this._attachEvents();
      this.render();
    }

    _buildDOM() {
      this.container.innerHTML = '';
      this.container.classList.add('chessboard-root');

      this.gridEl = document.createElement('div');
      this.gridEl.className = 'chessboard-grid';
      this.gridEl.setAttribute('role', 'grid');
      this.gridEl.setAttribute('aria-label', 'Chessboard');

      this.squareEls = new Array(64);
      for (let i = 0; i < 64; i++) {
        const sqEl = document.createElement('div');
        sqEl.className = 'board-square';
        sqEl.dataset.visualIndex = String(i);
        sqEl.setAttribute('role', 'gridcell');
        sqEl.setAttribute('tabindex', '-1');
        sqEl._renderKey = '';
        this.gridEl.appendChild(sqEl);
        this.squareEls[i] = sqEl;
      }

      // SVG layer for tactical arrows
      this.svgLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      this.svgLayer.setAttribute('class', 'board-arrow-layer');
      this.svgLayer.setAttribute('viewBox', '0 0 800 800');
      this.svgLayer.setAttribute('aria-hidden', 'true');

      // Promotion modal overlay inside board
      this.promoOverlay = document.createElement('div');
      this.promoOverlay.className = 'promo-overlay hidden';

      this.container.appendChild(this.gridEl);
      this.container.appendChild(this.svgLayer);
      this.container.appendChild(this.promoOverlay);
    }

    _cancelActiveDrag() {
      if (this.dragState) {
        if (this.dragState.ghostEl) {
          this.dragState.ghostEl.remove();
        }
        this.dragState = null;
      }
      this.rightDragState = null;
      this.previewArrow = null;
      this._updateDragHoverSquare(-1);
    }

    destroy() {
      this._cancelActiveDrag();
      for (const [target, evt, fn] of this._globalListeners) {
        target.removeEventListener(evt, fn);
      }
      this._globalListeners = [];
    }

    visualToSq(vr, vc) {
      const row = this.orientation === 'w' ? vr : 7 - vr;
      const col = this.orientation === 'w' ? vc : 7 - vc;
      return ChessApp.coordsToSq(row, col);
    }

    sqToVisual(sq) {
      const { row, col } = ChessApp.sqToCoords(sq);
      return {
        vr: this.orientation === 'w' ? row : 7 - row,
        vc: this.orientation === 'w' ? col : 7 - col
      };
    }

    getSquareFromClientPoint(clientX, clientY) {
      const rect = this.gridEl.getBoundingClientRect();
      if (
        clientX < rect.left || clientX >= rect.right ||
        clientY < rect.top || clientY >= rect.bottom
      ) {
        return -1;
      }
      const vc = Math.min(7, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * 8)));
      const vr = Math.min(7, Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * 8)));
      return this.visualToSq(vr, vc);
    }

    flip() {
      this.orientation = this.orientation === 'w' ? 'b' : 'w';
      this._cancelActiveDrag();
      this.cancelPromotion();
      this.render();
      return this.orientation;
    }

    setOrientation(color) {
      if (color === 'w' || color === 'b') {
        this.orientation = color;
        this._cancelActiveDrag();
        this.cancelPromotion();
        this.render();
      }
    }

    setShowCoordinates(show) {
      this.showCoordinates = !!show;
      this.render();
    }

    setShowLegalHints(show) {
      this.showLegalHints = !!show;
      this.render();
    }

    setAllowedColors(allowed) {
      this.allowedColors = {
        w: !!(allowed && allowed.w),
        b: !!(allowed && allowed.b)
      };
      if (this.selectedSq !== null) {
        const p = this.engine.board[this.selectedSq];
        if (!p || !this.allowedColors[p.color]) {
          this.clearSelection();
          this.render();
        }
      }
    }

    setEngineArrow(arrow) {
      if (arrow && typeof arrow.from === 'number' && typeof arrow.to === 'number') {
        this.engineArrow = { from: arrow.from, to: arrow.to, color: 'engine' };
      } else {
        this.engineArrow = null;
      }
      this._renderArrows();
    }

    setMoveBadge(badge) {
      const next = badge && typeof badge.sq === 'number' && badge.symbol ? badge : null;
      const changed =
        (this.moveBadge && this.moveBadge.sq) !== (next && next.sq) ||
        (this.moveBadge && this.moveBadge.symbol) !== (next && next.symbol) ||
        (this.moveBadge && this.moveBadge.color) !== (next && next.color);
      this.moveBadge = next;
      if (changed) this.render();
    }

    setBlindfoldConfig(cfg) {
      const prevMode = this.blindfoldConfig ? this.blindfoldConfig.mode : null;
      const nextMode = cfg ? cfg.mode : null;
      const prevAnti = !!(this.blindfoldConfig && this.blindfoldConfig.antiLeakClick);
      const nextAnti = !!(cfg && cfg.antiLeakClick);
      this.blindfoldConfig = cfg || null;
      if (prevMode !== nextMode || prevAnti !== nextAnti) {
        this.cancelPromotion();
        this.clearSelection();
        if (this.dragState && this.dragState.ghostEl) {
          this.dragState.ghostEl.remove();
        }
        this.dragState = null;
      }
      this.container.classList.toggle(
        'blindfold-active',
        !!(this.blindfoldConfig && this.blindfoldConfig.mode !== 'none' && !this.blindfoldConfig.isPeeking)
      );
      this.render();
    }

    setTouchDrawMode(enabled) {
      this.touchDrawMode = !!enabled;
      if (this.touchDrawMode && this.selectedSq !== null) {
        this.clearSelection();
        this.render();
      }
      this.container.classList.toggle('touch-draw-active', this.touchDrawMode);
    }

    clearSelection() {
      this.selectedSq = null;
      this.legalMovesFromSelected = [];
    }

    clearAnnotations() {
      if (this.highlightedSquares.size === 0 && this.arrows.length === 0) return;
      this.highlightedSquares.clear();
      this.arrows = [];
      this.previewArrow = null;
      this.render();
      this.onAnnotationsChanged();
    }

    _pickAnnotationColor(e) {
      if (e.shiftKey) return 'red';
      if (e.altKey) return 'blue';
      if (e.ctrlKey || e.metaKey) return 'amber';
      return 'green';
    }

    _attachEvents() {
      this.container.addEventListener('contextmenu', (e) => e.preventDefault());

      this.gridEl.addEventListener('pointerdown', (e) => {
        if (this.pendingPromotion) return;

        const sq = this.getSquareFromClientPoint(e.clientX, e.clientY);
        if (sq === -1) return;

        // Right-click OR touch/pen draw mode: tactical arrow or square highlight
        const isDrawPointer =
          e.button === 2 ||
          (this.touchDrawMode && (e.pointerType === 'touch' || e.pointerType === 'pen' || e.button === 0));
        if (isDrawPointer) {
          e.preventDefault();
          this._cancelActiveDrag();
          const color = this._pickAnnotationColor(e);
          this.rightDragState = {
            startSq: sq,
            currentSq: sq,
            color,
            pointerId: e.pointerId
          };
          try { this.gridEl.setPointerCapture(e.pointerId); } catch (_) {}
          return;
        }

        // Left-click: move or select/drag
        if (e.button !== 0) return;
        e.preventDefault();
        this._cancelActiveDrag();
        this.focusedSq = sq;

        // Blindfold custom square-click interception (Coordinate Click, Knight Path, Recall)
        if (this.blindfoldConfig && typeof this.blindfoldConfig.onSquareClick === 'function') {
          this.blindfoldConfig.onSquareClick(sq);
          return;
        }

        // Any left-click clears temporary right-click tactical drawings if not clicking a move
        const hadAnnotations = this.highlightedSquares.size > 0 || this.arrows.length > 0;

        const status = this.engine.getGameStatus();
        const piece = this.engine.board[sq];

        // Anti-leak blindfold clicking: any square can be selected as origin; legality is checked on destination
        if (this.blindfoldConfig && this.blindfoldConfig.antiLeakClick) {
          if (hadAnnotations) {
            this.highlightedSquares.clear();
            this.arrows = [];
            this.onAnnotationsChanged();
          }
          const canControlTurn = !!this.allowedColors[this.engine.turn];
          if (status.isGameOver || !canControlTurn) {
            this.clearSelection();
            this.render();
            return;
          }
          if (this.selectedSq !== null && this.selectedSq !== sq) {
            this._attemptBlindMove(this.selectedSq, sq);
            return;
          }
          const wasAlreadySelected = this.selectedSq === sq;
          this.selectedSq = sq;
          this.legalMovesFromSelected = [];
          this.render();

          const isTouch = e.pointerType === 'touch';
          const touchOffsetY = isTouch ? (this.gridEl.getBoundingClientRect().width / 8) * 0.55 : 0;
          const hideDragPiece =
            !this.blindfoldConfig.isPeeking &&
            this.blindfoldConfig.mode !== 'none' &&
            !this.blindfoldConfig.frozenBoard;

          this.dragState = {
            fromSq: sq,
            piece: hideDragPiece ? null : piece,
            isBlindDrag: true,
            startX: e.clientX,
            startY: e.clientY,
            isDragging: false,
            isTouch,
            touchOffsetY,
            wasAlreadySelected,
            hoverSq: sq,
            ghostEl: null,
            pointerId: e.pointerId
          };
          try { this.gridEl.setPointerCapture(e.pointerId); } catch (_) {}
          return;
        }

        // If a piece is already selected and user clicked a legal destination square -> play move!
        if (this.selectedSq !== null) {
          const isLegalTarget = this.legalMovesFromSelected.some((m) => m.to === sq);
          if (isLegalTarget) {
            if (hadAnnotations) {
              this.highlightedSquares.clear();
              this.arrows = [];
              this.onAnnotationsChanged();
            }
            this._attemptMove(this.selectedSq, sq);
            return;
          }
        }

        if (hadAnnotations) {
          this.highlightedSquares.clear();
          this.arrows = [];
          this.onAnnotationsChanged();
        }

        // Select friendly piece (if game ongoing and side is interactive)
        const canControlTurn = !!this.allowedColors[this.engine.turn];
        if (!status.isGameOver && canControlTurn && piece && piece.color === this.engine.turn) {
          const wasAlreadySelected = this.selectedSq === sq;
          this.selectedSq = sq;
          this.legalMovesFromSelected = this.engine.getLegalMoves(sq);
          this.render();

          const isTouch = e.pointerType === 'touch';
          const touchOffsetY = isTouch ? (this.gridEl.getBoundingClientRect().width / 8) * 0.55 : 0;

          this.dragState = {
            fromSq: sq,
            piece,
            startX: e.clientX,
            startY: e.clientY,
            isDragging: false,
            isTouch,
            touchOffsetY,
            wasAlreadySelected,
            hoverSq: sq,
            ghostEl: null,
            pointerId: e.pointerId
          };
          try { this.gridEl.setPointerCapture(e.pointerId); } catch (_) {}
        } else {
          this.clearSelection();
          this.render();
        }
      });

      this.gridEl.addEventListener('pointermove', (e) => {
        // Right-click arrow preview
        if (this.rightDragState && e.pointerId === this.rightDragState.pointerId) {
          const hoverSq = this.getSquareFromClientPoint(e.clientX, e.clientY);
          if (hoverSq === -1) {
            if (this.previewArrow) {
              this.rightDragState.currentSq = -1;
              this.previewArrow = null;
              this._renderArrows();
            }
            return;
          }
          if (hoverSq !== this.rightDragState.currentSq) {
            this.rightDragState.currentSq = hoverSq;
            this.previewArrow =
              hoverSq !== this.rightDragState.startSq
                ? { from: this.rightDragState.startSq, to: hoverSq, color: this.rightDragState.color }
                : null;
            this._renderArrows();
          }
          return;
        }

        // Left-click piece drag
        if (!this.dragState || e.pointerId !== this.dragState.pointerId) return;
        const dx = e.clientX - this.dragState.startX;
        const dy = e.clientY - this.dragState.startY;

        const targetY = e.clientY - (this.dragState.touchOffsetY || 0);

        if (!this.dragState.isDragging && Math.hypot(dx, dy) > 5) {
          this.dragState.isDragging = true;
          this._createDragGhost(
            this.dragState.piece,
            e.clientX,
            targetY,
            this.dragState.isTouch,
            this.dragState.isBlindDrag
          );
          this.render();
        }

        if (this.dragState.isDragging) {
          this._moveDragGhost(e.clientX, targetY);
          const hoverSq = this.getSquareFromClientPoint(e.clientX, targetY);
          if (hoverSq !== this.dragState.hoverSq) {
            this.dragState.hoverSq = hoverSq;
            this._updateDragHoverSquare(hoverSq);
          }
        }
      });

      const finishPointer = (e) => {
        // Complete right-click annotation
        if (this.rightDragState && e.pointerId === this.rightDragState.pointerId) {
          const endSq = this.getSquareFromClientPoint(e.clientX, e.clientY);
          const { startSq, color } = this.rightDragState;
          this.rightDragState = null;
          this.previewArrow = null;

          if (endSq !== -1) {
            if (endSq === startSq) {
              // Toggle square highlight
              if (this.highlightedSquares.get(startSq) === color) {
                this.highlightedSquares.delete(startSq);
              } else {
                this.highlightedSquares.set(startSq, color);
              }
            } else {
              // Toggle arrow
              const existingIdx = this.arrows.findIndex(
                (a) => a.from === startSq && a.to === endSq && a.color === color
              );
              if (existingIdx !== -1) {
                this.arrows.splice(existingIdx, 1);
              } else {
                // Replace arrow between same squares if different color, or push
                const sameEndpointsIdx = this.arrows.findIndex(
                  (a) => a.from === startSq && a.to === endSq
                );
                if (sameEndpointsIdx !== -1) {
                  this.arrows[sameEndpointsIdx].color = color;
                } else {
                  this.arrows.push({ from: startSq, to: endSq, color });
                }
              }
            }
            this.onAnnotationsChanged();
          }
          this.render();
          return;
        }

        // Complete left-click drag or click
        if (!this.dragState || e.pointerId !== this.dragState.pointerId) return;
        const ds = this.dragState;
        this.dragState = null;

        if (ds.ghostEl) {
          ds.ghostEl.remove();
        }

        if (ds.isDragging) {
          const dropY = e.clientY - (ds.touchOffsetY || 0);
          const dropSq = this.getSquareFromClientPoint(e.clientX, dropY);
          if (ds.isBlindDrag) {
            if (dropSq !== -1 && dropSq !== ds.fromSq) {
              this._attemptBlindMove(ds.fromSq, dropSq);
              return;
            }
            if (dropSq !== ds.fromSq) {
              this.clearSelection();
            }
            this.render();
            return;
          }
          if (dropSq !== -1 && dropSq !== ds.fromSq) {
            const isLegal = this.legalMovesFromSelected.some((m) => m.to === dropSq);
            if (isLegal) {
              this._attemptMove(ds.fromSq, dropSq);
              return;
            }
          }
          // Dropped back on origin or invalid square
          if (dropSq !== ds.fromSq) {
            this.clearSelection();
          }
          this.render();
        } else {
          // Pure click without dragging: toggle off if clicking same selected piece
          if (ds.wasAlreadySelected) {
            this.clearSelection();
            this.render();
          }
        }
      };

      const cancelPointer = (e) => {
        if (this.rightDragState && e.pointerId === this.rightDragState.pointerId) {
          this.rightDragState = null;
          this.previewArrow = null;
          this.render();
          return;
        }
        if (this.dragState && e.pointerId === this.dragState.pointerId) {
          const ds = this.dragState;
          this.dragState = null;
          if (ds.ghostEl) {
            ds.ghostEl.remove();
          }
          this._updateDragHoverSquare(-1);
          this.render();
        }
      };

      this.gridEl.addEventListener('pointerup', finishPointer);
      this.gridEl.addEventListener('pointercancel', cancelPointer);
      // Prevent iOS Safari rubber-band scrolling during active piece/arrow drags
      this.gridEl.addEventListener(
        'touchmove',
        (e) => {
          if (this.dragState || this.rightDragState) {
            e.preventDefault();
          }
        },
        { passive: false }
      );

      // Keyboard navigation across the chessboard grid
      this.gridEl.addEventListener('keydown', (e) => {
        if (this.pendingPromotion) return;
        const { vr, vc } = this.sqToVisual(this.focusedSq);
        let nvr = vr;
        let nvc = vc;
        if (e.key === 'ArrowUp') nvr = Math.max(0, vr - 1);
        else if (e.key === 'ArrowDown') nvr = Math.min(7, vr + 1);
        else if (e.key === 'ArrowLeft') nvc = Math.max(0, vc - 1);
        else if (e.key === 'ArrowRight') nvc = Math.min(7, vc + 1);
        else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this._handleSquareActivate(this.focusedSq);
          return;
        } else {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        this.focusedSq = this.visualToSq(nvr, nvc);
        this.render();
        const el = this.squareEls[nvr * 8 + nvc];
        if (el) el.focus();
      });

      const onWinPointerUp = (e) => finishPointer(e);
      const onWinPointerCancel = (e) => cancelPointer(e);
      const onWinBlur = () => {
        if (this.dragState || this.rightDragState) {
          this._cancelActiveDrag();
          this.render();
        }
      };
      // Escape cancels promotion or selection
      const onWinKeyDown = (e) => {
        if (e.key === 'Escape') {
          if (this.pendingPromotion) {
            this.cancelPromotion();
          } else if (this.selectedSq !== null) {
            this.clearSelection();
            this.render();
          }
        }
      };

      global.addEventListener('pointerup', onWinPointerUp);
      global.addEventListener('pointercancel', onWinPointerCancel);
      global.addEventListener('blur', onWinBlur);
      global.addEventListener('keydown', onWinKeyDown);
      this._globalListeners.push(
        [global, 'pointerup', onWinPointerUp],
        [global, 'pointercancel', onWinPointerCancel],
        [global, 'blur', onWinBlur],
        [global, 'keydown', onWinKeyDown]
      );
    }

    _handleSquareActivate(sq) {
      if (this.blindfoldConfig && typeof this.blindfoldConfig.onSquareClick === 'function') {
        this.blindfoldConfig.onSquareClick(sq);
        return;
      }
      const status = this.engine.getGameStatus();
      if (status.isGameOver || !this.allowedColors[this.engine.turn]) return;

      if (this.blindfoldConfig && this.blindfoldConfig.antiLeakClick) {
        if (this.selectedSq !== null && this.selectedSq !== sq) {
          this._attemptBlindMove(this.selectedSq, sq);
        } else {
          this.selectedSq = this.selectedSq === sq ? null : sq;
          this.legalMovesFromSelected = [];
          this.render();
        }
        return;
      }

      if (this.selectedSq !== null) {
        if (this.selectedSq === sq) {
          this.clearSelection();
          this.render();
          return;
        }
        if (this.legalMovesFromSelected.some((m) => m.to === sq)) {
          this._attemptMove(this.selectedSq, sq);
          return;
        }
      }

      const piece = this.engine.board[sq];
      if (piece && piece.color === this.engine.turn) {
        this.selectedSq = sq;
        this.legalMovesFromSelected = this.engine.getLegalMoves(sq);
        this.render();
      } else {
        this.clearSelection();
        this.render();
      }
    }

    _createDragGhost(piece, clientX, clientY, isTouch, isBlindDrag = false) {
      const rect = this.gridEl.getBoundingClientRect();
      const sqSize = rect.width / 8;
      const scale = isTouch ? 1.22 : 1.08;
      const ghost = document.createElement('div');
      if (isBlindDrag && !piece) {
        ghost.className = 'board-drag-ghost board-drag-ghost-blind';
        ghost.style.width = `${sqSize * 0.62}px`;
        ghost.style.height = `${sqSize * 0.62}px`;
      } else if (piece) {
        ghost.className = isTouch ? 'board-drag-ghost board-drag-ghost-touch' : 'board-drag-ghost';
        ghost.style.width = `${sqSize * scale}px`;
        ghost.style.height = `${sqSize * scale}px`;
        ghost.innerHTML = ChessApp.getPieceSVG(piece.color, piece.type);
      } else {
        return;
      }
      document.body.appendChild(ghost);
      this.dragState.ghostEl = ghost;
      this._moveDragGhost(clientX, clientY);
    }

    _moveDragGhost(clientX, clientY) {
      if (!this.dragState || !this.dragState.ghostEl) return;
      this.dragState.ghostEl.style.left = `${clientX}px`;
      this.dragState.ghostEl.style.top = `${clientY}px`;
    }

    _updateDragHoverSquare(hoverSq) {
      for (let i = 0; i < 64; i++) {
        this.squareEls[i].classList.remove('drag-hover');
      }
      if (hoverSq !== -1) {
        const { vr, vc } = this.sqToVisual(hoverSq);
        const visualIdx = vr * 8 + vc;
        if (this.squareEls[visualIdx]) {
          this.squareEls[visualIdx].classList.add('drag-hover');
        }
      }
    }

    _attemptBlindMove(fromSq, toSq) {
      const legal = this.engine.getLegalMoves(fromSq).filter((m) => m.to === toSq);
      if (legal.length > 0) {
        this._attemptMove(fromSq, toSq);
        return;
      }
      this.clearSelection();
      this.render();
      if (this.sound) this.sound.playIllegal();
      if (this.blindfoldConfig && typeof this.blindfoldConfig.onBlindMoveAttempt === 'function') {
        this.blindfoldConfig.onBlindMoveAttempt(fromSq, toSq);
      }
    }

    _attemptMove(fromSq, toSq) {
      if (this.engine.isPromotionMove(fromSq, toSq)) {
        this._cancelActiveDrag();
        this.pendingPromotion = { from: fromSq, to: toSq, color: this.engine.turn };
        this.render();
        this._showPromotionChooser(this.pendingPromotion);
        return;
      }
      this._executeMove(fromSq, toSq, null);
    }

    _showPromotionChooser(promoInfo) {
      const { vr, vc } = this.sqToVisual(promoInfo.to);
      const expandDown = vr === 0;

      this.promoOverlay.innerHTML = '';
      this.promoOverlay.classList.remove('hidden');

      const backdrop = document.createElement('div');
      backdrop.className = 'promo-backdrop';
      backdrop.addEventListener('click', () => this.cancelPromotion());

      const picker = document.createElement('div');
      picker.className = 'promo-picker';
      picker.setAttribute('role', 'dialog');
      picker.setAttribute('aria-label', 'Choose promotion piece');
      picker.style.left = `${vc * 12.5}%`;
      if (expandDown) {
        picker.style.top = '0%';
      } else {
        picker.style.bottom = '0%';
        picker.classList.add('promo-picker-up');
      }

      const choices = [
        { type: 'q', label: 'Queen' },
        { type: 'r', label: 'Rook' },
        { type: 'b', label: 'Bishop' },
        { type: 'n', label: 'Knight' }
      ];

      let firstBtn = null;
      for (const item of choices) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'promo-choice-btn';
        btn.title = `Promote to ${item.label}`;
        btn.setAttribute('aria-label', `Promote to ${item.label}`);
        btn.innerHTML = pieceMarkup(promoInfo.color, item.type);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const { from, to } = promoInfo;
          this.pendingPromotion = null;
          this.promoOverlay.classList.add('hidden');
          this._executeMove(from, to, item.type);
        });
        if (!firstBtn) firstBtn = btn;
        picker.appendChild(btn);
      }

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'promo-cancel-btn';
      cancelBtn.title = 'Cancel promotion (Esc)';
      cancelBtn.setAttribute('aria-label', 'Cancel promotion');
      cancelBtn.textContent = '✕';
      cancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cancelPromotion();
      });
      picker.appendChild(cancelBtn);

      this.promoOverlay.appendChild(backdrop);
      this.promoOverlay.appendChild(picker);
      if (firstBtn) firstBtn.focus();
    }

    cancelPromotion() {
      if (!this.pendingPromotion) return;
      this.pendingPromotion = null;
      this.promoOverlay.classList.add('hidden');
      this.promoOverlay.innerHTML = '';
      this.clearSelection();
      this.render();
    }

    _executeMove(fromSq, toSq, promotion) {
      const move = this.engine.makeMove({ from: fromSq, to: toSq, promotion });
      this.clearSelection();
      const hadAnnotations = this.highlightedSquares.size > 0 || this.arrows.length > 0;
      this.highlightedSquares.clear();
      this.arrows = [];
      if (hadAnnotations) this.onAnnotationsChanged();
      this.render();

      if (move) {
        const status = this.engine.getGameStatus();
        if (this.sound) this.sound.playForMove(move, status);
        this.onMovePlayed(move, status);
      }
    }

    render() {
      const bf = this.blindfoldConfig;
      const lastMove = this.engine.getLastMove();
      const inCheck = this.engine.isInCheck(this.engine.turn);
      const checkedKingSq = inCheck ? this.engine.findKing(this.engine.turn) : -1;

      const showCoords =
        bf && bf.showCoordinates !== undefined ? !!bf.showCoordinates : this.showCoordinates;
      const showLastMove = !bf || !!bf.isPeeking || !!bf.showLastMove;
      const showCheck = !bf || !!bf.isPeeking || !!bf.showCheck;
      const allowLegalHints = bf
        ? (!!bf.isPeeking || !!bf.showLegalHints) && !bf.antiLeakClick
        : this.showLegalHints;
      const sourceBoard =
        bf && bf.customBoard
          ? bf.customBoard
          : bf && bf.frozenBoard && !bf.isPeeking
          ? bf.frozenBoard
          : this.engine.board;

      const legalTargetMap = new Map();
      if (allowLegalHints && this.selectedSq !== null) {
        for (const m of this.legalMovesFromSelected) {
          legalTargetMap.set(m.to, m);
        }
      }

      for (let vr = 0; vr < 8; vr++) {
        for (let vc = 0; vc < 8; vc++) {
          const visualIdx = vr * 8 + vc;
          const sq = this.visualToSq(vr, vc);
          const { row, col } = ChessApp.sqToCoords(sq);
          const isLight = (row + col) % 2 === 0;

          const sqEl = this.squareEls[visualIdx];
          sqEl.className = `board-square ${isLight ? 'sq-light' : 'sq-dark'}`;
          sqEl.dataset.square = ChessApp.sqToAlgebraic(sq);

          if (this.selectedSq === sq) sqEl.classList.add('sq-selected');
          if (showLastMove && lastMove && (lastMove.from === sq || lastMove.to === sq)) {
            sqEl.classList.add('sq-last-move');
          }
          if (showCheck && checkedKingSq === sq) sqEl.classList.add('sq-in-check');

          // Blindfold custom highlights (vision/recall/knight path)
          if (bf && bf.customHighlights && bf.customHighlights.has(sq)) {
            const hlKey = bf.customHighlights.get(sq);
            if (hlKey) sqEl.classList.add(`sq-bf-${hlKey}`);
          }

          // Recall reconstruction diff overlay class
          const diffInfo = bf && bf.diffOverlays ? bf.diffOverlays.get(sq) : null;
          if (diffInfo && diffInfo.status) {
            sqEl.classList.add(`sq-bf-${diffInfo.status}`);
          }

          // Right-click custom square highlight
          sqEl.style.removeProperty('--custom-hl');
          if (this.highlightedSquares.has(sq)) {
            const cKey = this.highlightedSquares.get(sq);
            const palette = ANNOTATION_COLORS[cKey] || ANNOTATION_COLORS.green;
            sqEl.classList.add('sq-annotated');
            sqEl.style.setProperty('--custom-hl', palette.square);
          }

          // Piece SVG or blindfold representation (diffed via renderKey)
          const piece = sourceBoard[sq];
          const isDraggedSource =
            !!(this.dragState && this.dragState.isDragging && this.dragState.fromSq === sq);
          const sqAlg = ChessApp.sqToAlgebraic(sq);
          const showPiecePlain = !bf || bf.customBoard || bf.isPeeking || bf.frozenBoard || bf.mode === 'none';
          const isFadedOut = !!(bf && bf.mode === 'progressive' && bf.fadedSquares && bf.fadedSquares.has(sq));
          const bfOpacity = bf && bf.mode === 'progressive' ? (typeof bf.pieceOpacity === 'number' ? bf.pieceOpacity.toFixed(2) : '1.00') : '';
          const badgeLabel = bf && bf.squareBadges && bf.squareBadges.has(sq) ? bf.squareBadges.get(sq) : '';
          const legalMove = legalTargetMap.has(sq) ? legalTargetMap.get(sq) : null;
          const isLegalCap = legalMove ? (legalMove.captured !== null || !!piece) : false;
          const mb = this.moveBadge && this.moveBadge.sq === sq ? this.moveBadge : null;
          const diffKey = diffInfo ? `${diffInfo.status}:${diffInfo.expectedPiece ? diffInfo.expectedPiece.color + diffInfo.expectedPiece.type : ''}` : '';
          const renderKey = [
            showCoords ? (vc === 0 ? ChessApp.RANKS[row] : '') : '',
            showCoords ? (vr === 7 ? ChessApp.FILES[col] : '') : '',
            piece ? `${piece.color}${piece.type}` : '',
            isDraggedSource ? 'd' : '',
            bf ? bf.mode : '',
            showPiecePlain ? 'p' : '',
            isFadedOut ? 'f' : '',
            bfOpacity,
            diffKey,
            badgeLabel,
            legalMove ? (isLegalCap ? 'lc' : 'ld') : '',
            mb ? `${mb.color}:${mb.symbol}:${mb.title || ''}` : ''
          ].join('|');

          sqEl.setAttribute('tabindex', this.focusedSq === sq ? '0' : '-1');
          const pieceDesc = piece && showPiecePlain
            ? `${piece.color === 'w' ? 'White' : 'Black'} ${PIECE_NAMES[piece.type] || piece.type}`
            : 'empty';
          sqEl.setAttribute('aria-label', `${sqAlg}, ${pieceDesc}`);

          if (sqEl._renderKey !== renderKey) {
            sqEl._renderKey = renderKey;
            let html = '';

            if (showCoords) {
              if (vc === 0) {
                html += `<span class="coord-label coord-rank" aria-hidden="true">${ChessApp.RANKS[row]}</span>`;
              }
              if (vr === 7) {
                html += `<span class="coord-label coord-file" aria-hidden="true">${ChessApp.FILES[col]}</span>`;
              }
            }

            if (piece) {
              if (showPiecePlain) {
                html += `<div class="board-piece${isDraggedSource ? ' piece-dragging-origin' : ''}">${pieceMarkup(
                  piece.color,
                  piece.type
                )}</div>`;
              } else if (bf.mode === 'silhouette') {
                html += `<div class="bf-silhouette-dot bf-sil-${piece.color}${isDraggedSource ? ' piece-dragging-origin' : ''}" aria-hidden="true"></div>`;
              } else if (bf.mode === 'progressive') {
                const opacity = typeof bf.pieceOpacity === 'number' ? bf.pieceOpacity : 1;
                if (!isFadedOut && opacity > 0.01) {
                  html += `<div class="board-piece${isDraggedSource ? ' piece-dragging-origin' : ''}" style="opacity:${opacity.toFixed(2)};">${pieceMarkup(
                    piece.color,
                    piece.type
                  )}</div>`;
                }
              }
            }

            if (diffInfo && diffInfo.status === 'missing' && diffInfo.expectedPiece) {
              html += `<div class="board-piece bf-missing-ghost">${pieceMarkup(
                diffInfo.expectedPiece.color,
                diffInfo.expectedPiece.type
              )}</div>`;
            } else if (diffInfo && diffInfo.status === 'wrong' && diffInfo.expectedPiece) {
              html += `<div class="bf-wrong-hint">${pieceMarkup(
                diffInfo.expectedPiece.color,
                diffInfo.expectedPiece.type
              )}</div>`;
            }

            if (badgeLabel) {
              html += `<span class="bf-sq-badge">${escapeBoardHtml(badgeLabel)}</span>`;
            }

            if (legalMove) {
              html += `<span class="legal-hint ${isLegalCap ? 'legal-capture' : 'legal-dot'}" aria-hidden="true"></span>`;
            }

            if (mb) {
              html += `<span class="board-move-badge" style="background:${escapeBoardHtml(mb.color)};" title="${escapeBoardHtml(mb.title || '')}">${escapeBoardHtml(mb.symbol)}</span>`;
            }

            sqEl.innerHTML = html;
          }
        }
      }

      this._renderArrows();
    }

    _renderArrows() {
      const baseArrows = this.engineArrow ? [this.engineArrow].concat(this.arrows) : this.arrows.slice();
      const allArrows = this.previewArrow ? baseArrows.concat([this.previewArrow]) : baseArrows;
      if (allArrows.length === 0) {
        this.svgLayer.innerHTML = '';
        return;
      }

      const cell = 100; // 800 / 8
      const parts = [];

      for (const arrow of allArrows) {
        const start = this.sqToVisual(arrow.from);
        const end = this.sqToVisual(arrow.to);
        const palette = ANNOTATION_COLORS[arrow.color] || ANNOTATION_COLORS.green;
        const fill = palette.arrow;

        const x1 = start.vc * cell + 50;
        const y1 = start.vr * cell + 50;
        const x2 = end.vc * cell + 50;
        const y2 = end.vr * cell + 50;

        const dvc = end.vc - start.vc;
        const dvr = end.vr - start.vr;
        const isKnightMove =
          (Math.abs(dvc) === 1 && Math.abs(dvr) === 2) ||
          (Math.abs(dvc) === 2 && Math.abs(dvr) === 1);

        if (isKnightMove) {
          // Authentic L-shaped knight arrow: move along longer leg first, then turn 90 deg
          let midX, midY;
          if (Math.abs(dvr) === 2) {
            midX = x1;
            midY = y2;
          } else {
            midX = x2;
            midY = y1;
          }
          parts.push(this._buildSegmentAndHead(x1, y1, midX, midY, x2, y2, fill));
        } else {
          parts.push(this._buildStraightArrow(x1, y1, x2, y2, fill));
        }
      }

      this.svgLayer.innerHTML = parts.join('');
    }

    _buildStraightArrow(x1, y1, x2, y2, color) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 1) return '';

      const ux = dx / len;
      const uy = dy / len;
      const px = -uy;
      const py = ux;

      const startOffset = 20;
      const headLen = 36;
      const shaftHalf = 10;
      const headHalf = 25;
      const endTrim = 8;

      const sx = x1 + ux * startOffset;
      const sy = y1 + uy * startOffset;
      const tipX = x2 - ux * endTrim;
      const tipY = y2 - uy * endTrim;
      const neckX = tipX - ux * headLen;
      const neckY = tipY - uy * headLen;

      const pts = [
        `${sx + px * shaftHalf},${sy + py * shaftHalf}`,
        `${neckX + px * shaftHalf},${neckY + py * shaftHalf}`,
        `${neckX + px * headHalf},${neckY + py * headHalf}`,
        `${tipX},${tipY}`,
        `${neckX - px * headHalf},${neckY - py * headHalf}`,
        `${neckX - px * shaftHalf},${neckY - py * shaftHalf}`,
        `${sx - px * shaftHalf},${sy - py * shaftHalf}`
      ].join(' ');

      return `<polygon points="${pts}" fill="${color}" />`;
    }

    _buildSegmentAndHead(x1, y1, mx, my, x2, y2, color) {
      const dx1 = mx - x1;
      const dy1 = my - y1;
      const len1 = Math.hypot(dx1, dy1);
      const ux1 = dx1 / len1;
      const uy1 = dy1 / len1;

      const sx = x1 + ux1 * 20;
      const sy = y1 + uy1 * 20;

      // Second leg direction
      const dx2 = x2 - mx;
      const dy2 = y2 - my;
      const len2 = Math.hypot(dx2, dy2);
      const ux2 = dx2 / len2;
      const uy2 = dy2 / len2;
      const px2 = -uy2;
      const py2 = ux2;

      const headLen = 36;
      const shaftWidth = 20;
      const headHalf = 25;
      const endTrim = 8;

      const tipX = x2 - ux2 * endTrim;
      const tipY = y2 - uy2 * endTrim;
      const neckX = tipX - ux2 * headLen;
      const neckY = tipY - uy2 * headLen;

      const headPts = [
        `${neckX + px2 * headHalf},${neckY + py2 * headHalf}`,
        `${tipX},${tipY}`,
        `${neckX - px2 * headHalf},${neckY - py2 * headHalf}`
      ].join(' ');

      const solidColor = color.replace(/rgba\(([^)]+),\s*[\d.]+\)/, 'rgb($1)');
      return `
        <g opacity="0.86">
          <polyline points="${sx},${sy} ${mx},${my} ${neckX},${neckY}"
            fill="none" stroke="${solidColor}" stroke-width="${shaftWidth}"
            stroke-linecap="butt" stroke-linejoin="round" />
          <polygon points="${headPts}" fill="${solidColor}" />
        </g>
      `;
    }
  }

  ChessApp.ChessBoardUI = ChessBoardUI;
})(window);
