-- Schema initialization for PokerStars Tournament Hand Histories
CREATE TABLE IF NOT EXISTS migrations (
  id INT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(255) NOT NULL UNIQUE,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS players (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournaments (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  site VARCHAR(50) NOT NULL DEFAULT 'PokerStars',
  tournament_number BIGINT NOT NULL UNIQUE,
  name VARCHAR(255),
  currency VARCHAR(10),
  buyin_prize DECIMAL(10,2),
  buyin_bounty DECIMAL(10,2),
  fee DECIMAL(10,2),
  max_seats TINYINT,
  game VARCHAR(50), -- e.g., NLHE
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hands (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  pokerstars_hand_id BIGINT NOT NULL UNIQUE,
  tournament_id BIGINT NOT NULL,
  table_name VARCHAR(100),
  max_seats TINYINT,
  button_seat TINYINT,
  level_label VARCHAR(50),
  small_blind INT,
  big_blind INT,
  ante INT,
  started_at DATETIME,
  total_pot INT,
  rake INT,
  board_flop VARCHAR(20), -- e.g., "9s 5h Ah"
  board_turn VARCHAR(2), -- e.g., "Qd"
  board_river VARCHAR(2), -- e.g., "Kc"
  FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hand_players (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  hand_id BIGINT NOT NULL,
  player_id BIGINT NOT NULL,
  seat_no TINYINT,
  stack_start INT,
  bounty DECIMAL(10,2),
  is_button BOOLEAN DEFAULT FALSE,
  UNIQUE KEY uniq_hand_player (hand_id, player_id),
  FOREIGN KEY (hand_id) REFERENCES hands(id) ON DELETE CASCADE,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS actions (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  hand_id BIGINT NOT NULL,
  street ENUM('PREFLOP','FLOP','TURN','RIVER','SUMMARY') NOT NULL,
  action_order INT NOT NULL,
  player_id BIGINT,
  action_type ENUM('POSTS_ANTE','POSTS_SB','POSTS_BB','FOLD','CHECK','CALL','BET','RAISE','ALL_IN','UNCALLED_RETURN','COLLECTED','SHOWS','DOESNT_SHOW','SITS_OUT','RETURNS','TIMEOUT') NOT NULL,
  amount INT,
  raise_to INT,
  info VARCHAR(255),
  FOREIGN KEY (hand_id) REFERENCES hands(id) ON DELETE CASCADE,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE SET NULL,
  INDEX idx_actions_hand_street (hand_id, street, action_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hole_cards (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  hand_id BIGINT NOT NULL,
  player_id BIGINT NOT NULL,
  card1 CHAR(2) NOT NULL,
  card2 CHAR(2) NOT NULL,
  revealed_by ENUM('DEALT','SHOWDOWN') NOT NULL,
  shown BOOLEAN DEFAULT TRUE,
  UNIQUE KEY uniq_hole (hand_id, player_id, revealed_by),
  FOREIGN KEY (hand_id) REFERENCES hands(id) ON DELETE CASCADE,
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
