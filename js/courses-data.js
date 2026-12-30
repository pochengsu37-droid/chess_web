/**
 * Built-in Interactive Courses for Chess Training Studio
 * Includes José Raúl Capablanca's "Chess Fundamentals" (Public Domain).
 */
(function (global) {
  'use strict';

  const ChessApp = (global.ChessApp = global.ChessApp || {});

  ChessApp.BUILTIN_COURSE_PGNS = [
    {
      id: 'capablanca-chess-fundamentals',
      title: 'Chess Fundamentals',
      author: 'José Raúl Capablanca',
      source: 'Public Domain Classic (Interactive Edition)',
      pgn: `[Event "Ch. 1: Simple Mates — King & Rook vs. King"]
[ChapterName "Ch. 1: King & Rook vs. King"]
[FEN "8/8/8/4k3/8/8/8/R3K3 w - - 0 1"]
[Orientation "w"]

{ Capablanca begins Chess Fundamentals with basic checkmates. With King and Rook vs. King, the secret is to cut off the enemy King with the Rook and march your own King up to squeeze it to the edge of the board. }
1. Ra4! { [%cal Ga4h4] Cut off the Black King along the 4th rank so it cannot cross toward the center. }
1... Kd5 2. Ke2 Ke5 3. Ke3 Kd5 4. Rd4+ { Drive the Black King back one rank further, or force it to yield ground. }
4... Ke5 5. Kd3 Kf5 6. Re4 Kg5 7. Ke3 Kf5 8. Kf3 Kg5 9. Rf4 Kg6 10. Kg4 Kh6 11. Rf5 Kg6 12. Kf4 Kh6 13. Rg5 Kh7 14. Kf5 Kh6 15. Kf6 Kh7 16. Rh5+ Kg8 17. Rh6 Kf8 18. Rh8# { A clean edge mate. Notice how the Rook never needed to give pointless checks—it simply restricted the enemy King rank by rank. } 1-0

[Event "Ch. 2: Pawn Endings — Opposition & Promotion"]
[ChapterName "Ch. 2: Pawn Endings & Opposition"]
[FEN "8/8/8/4k3/8/4P3/4K3/8 w - - 0 1"]
[Orientation "w"]

{ In King and Pawn endings, the King must lead the way in front of the pawn. Capablanca emphasizes direct opposition: when the Kings face each other with one square between them, the player NOT to move holds the advantage. }
1. Kd3! { Advance the King in front of the pawn rather than pushing 1. e4 prematurely. }
(1. e4? Kxe4 { Pushing too early without King support loses the pawn or the win. })
1... Kd5 2. e4+ Ke5 3. Ke3 { Now White's King maintains the key squares in front of the e-pawn. }
3... Ke6 4. Kd4 Kd6 5. e5+ Ke6 6. Ke4 Ke7 7. Kd5 Kd7 8. e6+ Ke7 9. Ke5 Ke8 10. Kd6 Kd8 11. e7+ Ke8 12. Kf6! { Avoid 12. Ke6?? which would be stalemate! Instead, step aside with 12. Kf6 to control e7 and e8. }
(12. Ke6?? { Stalemate! Black has no legal moves. })
12... Kd7 13. Kf7 Kd6 14. e8=Q { The pawn promotes cleanly. } 1-0

[Event "Ch. 3: Opening Principles — Center & Development"]
[ChapterName "Ch. 3: Opening Principles"]
[Orientation "w"]

{ Capablanca's core opening rule: "The main thing is to develop the pieces quickly, and to get them into play as fast as possible." Fight for the center with pawns and minor pieces before launching premature flank attacks. }
1. e4 e5 2. Nf3 Nc6 3. Bb5 { [%cal Gb5e8,Gc6e5] The Ruy Lopez: develops a piece with tempo by threatening the defender of e5, while preparing castling. }
3... a6 4. Ba4 Nf6 5. O-O { [%cal Ge1g1,Gf1e1] Castle early to safeguard the King and bring the Rook toward the center e-file. }
5... Be7 6. Re1 b5 7. Bb3 d6 8. c3 { Prepares d4 to build a strong pawn center while giving the Bishop a retreat square on c2. }
8... O-O 9. h3 { Prevents ...Bg4 pinning the f3-Knight before playing d4. }
9... Na5 10. Bc2 c5 11. d4 { White achieves the ideal central break with harmonious piece coordination. } *

[Event "Ch. 4: Capablanca's Endgame Technique (Rook on the 7th)"]
[ChapterName "Ch. 4: Rook on the 7th Rank"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"]
[Orientation "w"]

{ Capablanca famously taught that a Rook on the 7th rank is worth a pawn in practical play because it attacks the base of the opponent's pawns and confines the enemy King to the back rank. }
1. Rd7! { [%cal Gd7a7,Gd7g7] Immediately seizes the 7th rank. Notice how Black's King is trapped on the 8th rank. }
1... Kf8 2. Kf1 Ke8 3. Ra7 { [%cal Ga7f7] Keeps the Rook active on the 7th while White's King marches into the center. }
3... Kf8 4. Ke2 Kg8 5. Kd3 Kf8 6. Kd4 Kg8 7. Kd5 Kf8 8. Kd6 Kg8 9. Ke7 { White's King and Rook coordinate effortlessly to dominate the board. } *

[Event "Ch. 5: Instructive Model Game — Capablanca vs. Amateur"]
[ChapterName "Ch. 5: Model Attacking Game"]
[Orientation "w"]

{ An instructive game illustrating Capablanca's principles: rapid development, central control, and exploiting an opponent's loss of time. }
1. e4 e5 2. Nf3 Nc6 3. Bb5 d6 4. d4 Bd7 5. Nc3 Nf6 6. O-O Be7 7. Re1 exd4 8. Nxd4 Nxd4 9. Qxd4 Bxb5 10. Nxb5 { White leads in development and controls the center. }
10... O-O 11. Bg5 h6 12. Bh4 Nd7 13. Bxe7 Qxe7 14. Nxc7 { [%cal Gc7a8,Gc7e8] A classic tactical shot made possible by superior piece activity. }
14... Rac8 15. Nd5 Qe5 16. Qxe5 dxe5 17. Ne7+ { [%cal Ge7c8,Ge7g8] Winning the Rook on c8 via the Knight fork. } 1-0`
    }
  ];
})(window);
