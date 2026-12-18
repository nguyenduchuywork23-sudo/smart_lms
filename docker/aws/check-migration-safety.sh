#!/usr/bin/env bash
# ==============================================================================
# Smart LMS — Fail-Closed Prisma Migration Backward-Compatibility Gate
# ==============================================================================
# Supports:
#   check-migration-safety.sh [--base <git-ref>] [--target <git-ref>]
#   check-migration-safety.sh --file <migration.sql> [--file <migration2.sql> ...]
#
# Fail-Closed Guarantees:
#   1. Unreadable/missing `--file`, unresolvable `--base` or `--target`, failed
#      `git merge-base`, failed `git diff`, or failed `git show` -> `exit 1`.
#   2. Historical migration immutability: ANY non-`A` git status (`M`, `D`, `R*`,
#      `C*`, `T`, `U`) on ANY `migration.sql` or `migration_lock.toml` -> `exit 1`.
#   3. Portable `awk` character-state SQL lexer:
#      - Strips `--` line comments and multi-line/nested `/* ... */` block comments
#        (failing closed on unclosed `/*`, `'...'`, `"..."`, or `$tag$...$tag$`).
#      - Recognizes `expand-contract-approved` ONLY inside a genuine top-level `--`
#        single-line comment (NEVER inside `'...'`, `"..."`, `/* ... */`, or
#        `$tag$...$tag$`), and ONLY when the SQL has zero lexical errors.
#      - Stores decoded `'...'` (unescaping `''` -> `'`) and `$tag$...$tag$` bodies
#        in `lit_pool`, inspects PL/pgSQL `DO` blocks for dynamic `EXECUTE` and
#        inner destructive DDL, and blocks `DROP SCHEMA`, `ALTER SCHEMA ... RENAME`,
#        `DROP DATABASE`, top-level `EXECUTE`, and all 8 Expand-and-Contract DDL rules.
# ==============================================================================
set -Eeuo pipefail

APPROVAL_MARKER="-- expand-contract-approved"
BASE_REF="origin/main"
TARGET_REF="HEAD"
EXPLICIT_FILES=()

die_gate() {
  printf '[migration-safety] ERROR: %s\n' "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)
      [[ $# -ge 2 && -n "${2:-}" ]] || die_gate "Option --base requires a non-empty git ref argument."
      BASE_REF="$2"
      shift 2
      ;;
    --target)
      [[ $# -ge 2 && -n "${2:-}" ]] || die_gate "Option --target requires a non-empty git ref argument."
      TARGET_REF="$2"
      shift 2
      ;;
    --file)
      [[ $# -ge 2 && -n "${2:-}" ]] || die_gate "Option --file requires a non-empty file path argument."
      EXPLICIT_FILES+=("$2")
      shift 2
      ;;
    --*)
      die_gate "Unknown option '$1'."
      ;;
    *)
      BASE_REF="$1"
      shift
      ;;
  esac
done

# Portable awk character-state SQL lexer & Expand-and-Contract DDL rule analyzer.
# Exit codes:
#   0 = backward-compatible additive SQL
#   2 = lexical syntax error (unclosed comment, string, identifier, or dollar-quote)
#   3 = destructive DDL violation(s) printed on stdout
#   4 = approved via genuine top-level `-- expand-contract-approved` comment (0 lexical errors)
analyze_sql_payload() {
  local sql_label="$1"
  local sql_raw="$2"

  local awk_out=""
  local awk_rc=0
  set +e
  awk_out="$(
    awk '
      function add_violation(rule) {
        if (!(rule in seen_rules)) {
          seen_rules[rule] = 1
          violations[++v_count] = rule
        }
      }

      function trim_str(s) {
        sub(/^[[:space:]]+/, "", s)
        sub(/[[:space:]]+$/, "", s)
        return s
      }

      function match_dollar_delim(text, pos, total_len,    ch2, j, chj) {
        if (substr(text, pos, 1) != "$") return ""
        if (pos >= total_len) return ""
        ch2 = substr(text, pos + 1, 1)
        if (ch2 == "$") return "$$"
        if (ch2 !~ /[A-Za-z_]/) return ""
        j = pos + 2
        while (j <= total_len) {
          chj = substr(text, j, 1)
          if (chj == "$") {
            return substr(text, pos, j - pos + 1)
          }
          if (chj !~ /[A-Za-z0-9_]/) {
            return ""
          }
          j++
        }
        return ""
      }

      function split_top_level_commas(text, out_arr,    i, n, ch, depth, cur, count) {
        n = length(text)
        depth = 0
        cur = ""
        count = 0
        for (i = 1; i <= n; i++) {
          ch = substr(text, i, 1)
          if (ch == "(") {
            depth++
            cur = cur ch
          } else if (ch == ")") {
            if (depth > 0) depth--
            cur = cur ch
          } else if (ch == "," && depth == 0) {
            out_arr[++count] = trim_str(cur)
            cur = ""
          } else {
            cur = cur ch
          }
        }
        if (length(trim_str(cur)) > 0) {
          out_arr[++count] = trim_str(cur)
        }
        return count
      }

      function strip_parens_content(text,    i, n, ch, depth, out) {
        n = length(text)
        depth = 0
        out = ""
        for (i = 1; i <= n; i++) {
          ch = substr(text, i, 1)
          if (ch == "(") {
            depth++
            out = out " "
          } else if (ch == ")") {
            if (depth > 0) depth--
            out = out " "
          } else if (depth == 0) {
            out = out ch
          }
        }
        return out
      }

      function analyze_alter_action(clause,    top_clause, m, tok, act, idx, has_nn, has_def) {
        top_clause = trim_str(strip_parens_content(clause))
        gsub(/[[:space:]]+/, " ", top_clause)
        m = split(top_clause, tok, " ")
        if (m == 0) return

        act = tok[1]
        if (act == "drop") {
          add_violation("ALTER TABLE ... DROP [COLUMN/CONSTRAINT]")
          return
        }

        if (act == "rename") {
          if (tok[2] == "to") {
            add_violation("ALTER TABLE ... RENAME TO")
          } else {
            add_violation("ALTER TABLE ... RENAME [COLUMN]")
          }
          return
        }

        if (act == "alter") {
          idx = 2
          if (tok[idx] == "column") idx++
          idx++
          if (idx <= m) {
            if (tok[idx] == "type" || (tok[idx] == "set" && tok[idx + 1] == "data" && tok[idx + 2] == "type")) {
              add_violation("ALTER [COLUMN] ... TYPE")
            } else if (tok[idx] == "set" && tok[idx + 1] == "not" && tok[idx + 2] == "null") {
              add_violation("ALTER [COLUMN] ... SET NOT NULL")
            }
          }
          return
        }

        if (act == "add") {
          if (tok[2] == "constraint" || tok[2] == "primary" || tok[2] == "unique" || tok[2] == "foreign" || tok[2] == "check" || tok[2] == "exclude") {
            return
          }
          has_nn = 0
          has_def = 0
          for (idx = 2; idx <= m; idx++) {
            if (tok[idx] == "not" && tok[idx + 1] == "null") {
              has_nn = 1
            }
            if (tok[idx] == "default" || tok[idx] == "generated") {
              has_def = 1
            }
          }
          if (has_nn && !has_def) {
            add_violation("ADD [COLUMN] ... NOT NULL without DEFAULT")
          }
          return
        }
      }

      function strip_plpgsql_headers(raw_inner,    s, m, tok, idx, out, k) {
        s = trim_str(raw_inner)
        gsub(/[[:space:]]+/, " ", s)
        m = split(s, tok, " ")
        idx = 1
        while (idx <= m) {
          if (tok[idx] == "begin" || tok[idx] == "else" || tok[idx] == "loop" || tok[idx] == "exception") {
            idx++
          } else if (tok[idx] == "if" || tok[idx] == "elsif" || tok[idx] == "when") {
            while (idx <= m && tok[idx] != "then") idx++
            if (idx <= m && tok[idx] == "then") idx++
          } else if (tok[idx] == "for" || tok[idx] == "while") {
            while (idx <= m && tok[idx] != "loop") idx++
            if (idx <= m && tok[idx] == "loop") idx++
          } else if (tok[idx] == "end") {
            return ""
          } else if (tok[idx] == "declare") {
            return ""
          } else {
            break
          }
        }
        out = ""
        for (k = idx; k <= m; k++) {
          out = (out == "" ? tok[k] : out " " tok[k])
        }
        return out
      }

      function inspect_do_plpgsql_body(body_sql, depth,    b_state, b_block, b_lexed, b_ident, b_lit, b_delim, b_dlen, b_len, bi, bc, bc2, b_id, bt_n, bt_arr, ti, bs_n, bs_arr, si, unwrapped) {
        if (depth > 4) {
          add_violation("EXCESSIVE_NESTED_DO_BLOCK")
          return
        }
        b_state = 0
        b_block = 0
        b_lexed = ""
        b_ident = ""
        b_lit = ""
        b_delim = ""
        b_dlen = 0
        b_len = length(body_sql)
        bi = 1

        while (bi <= b_len) {
          bc = substr(body_sql, bi, 1)
          bc2 = (bi < b_len) ? substr(body_sql, bi + 1, 1) : ""

          if (b_block > 0) {
            if (bc == "/" && bc2 == "*") {
              b_block++
              bi += 2
              continue
            }
            if (bc == "*" && bc2 == "/") {
              b_block--
              if (b_block == 0) b_lexed = b_lexed " "
              bi += 2
              continue
            }
            bi++
            continue
          }

          if (b_state == 1) {
            if (bc == "\n") {
              b_state = 0
              b_lexed = b_lexed " "
            }
            bi++
            continue
          }

          if (b_state == 2) {
            if (bc == "\047") {
              if (bc2 == "\047") {
                b_lit = b_lit "\047"
                bi += 2
                continue
              }
              b_state = 0
              b_id = ++lit_count
              lit_pool[b_id] = b_lit
              b_lit = ""
              b_lexed = b_lexed " __str_lit_" b_id "__ "
              bi++
              continue
            }
            b_lit = b_lit bc
            bi++
            continue
          }

          if (b_state == 3) {
            if (bc == "\"") {
              if (bc2 == "\"") {
                b_ident = b_ident "_"
                bi += 2
                continue
              }
              b_state = 0
              gsub(/[^a-zA-Z0-9_]/, "_", b_ident)
              b_lexed = b_lexed " qident_" tolower(b_ident) " "
              b_ident = ""
              bi++
              continue
            }
            b_ident = b_ident bc
            bi++
            continue
          }

          if (b_state == 4) {
            if (substr(body_sql, bi, b_dlen) == b_delim) {
              b_state = 0
              b_id = ++lit_count
              lit_pool[b_id] = b_lit
              b_lit = ""
              b_lexed = b_lexed " __str_lit_" b_id "__ "
              bi += b_dlen
              continue
            }
            b_lit = b_lit bc
            bi++
            continue
          }

          if (bc == "-" && bc2 == "-") {
            b_state = 1
            bi += 2
            continue
          }
          if (bc == "/" && bc2 == "*") {
            b_block = 1
            bi += 2
            continue
          }
          if (bc == "\047") {
            b_state = 2
            b_lit = ""
            bi++
            continue
          }
          if (bc == "\"") {
            b_state = 3
            b_ident = ""
            bi++
            continue
          }
          if (bc == "$") {
            b_delim = match_dollar_delim(body_sql, bi, b_len)
            if (b_delim != "") {
              b_state = 4
              b_dlen = length(b_delim)
              b_lit = ""
              bi += b_dlen
              continue
            }
          }

          if (bc == "(" || bc == ")" || bc == "," || bc == ";") {
            b_lexed = b_lexed " " bc " "
          } else {
            b_lexed = b_lexed tolower(bc)
          }
          bi++
        }

        if (b_block > 0) { lex_error_msg = "UNCLOSED_DO_BLOCK_COMMENT"; return }
        if (b_state == 2) { lex_error_msg = "UNCLOSED_DO_STRING_LITERAL"; return }
        if (b_state == 3) { lex_error_msg = "UNCLOSED_DO_QUOTED_IDENTIFIER"; return }
        if (b_state == 4) { lex_error_msg = "UNCLOSED_DO_DOLLAR_QUOTE"; return }

        gsub(/[[:space:]]+/, " ", b_lexed)
        bt_n = split(trim_str(b_lexed), bt_arr, " ")
        for (ti = 1; ti <= bt_n; ti++) {
          if (bt_arr[ti] == "execute") {
            add_violation("DO block with dynamic EXECUTE")
          }
        }

        bs_n = split(b_lexed, bs_arr, ";")
        for (si = 1; si <= bs_n; si++) {
          unwrapped = strip_plpgsql_headers(bs_arr[si])
          if (unwrapped != "") {
            analyze_statement(unwrapped, depth + 1)
          }
        }
      }

      function analyze_statement(raw_stmt, do_depth,    stmt, n, tok, idx, actions_str, c_count, clauses, c_idx, k, lit_key, found_do_lit) {
        stmt = trim_str(raw_stmt)
        gsub(/[[:space:]]+/, " ", stmt)
        if (length(stmt) == 0) return

        n = split(stmt, tok, " ")
        if (n == 0) return

        # Schema / Database / Dynamic EXECUTE rules
        if (tok[1] == "drop" && (tok[2] == "schema" || (tok[2] == "if" && tok[3] == "exists" && tok[4] == "schema"))) {
          add_violation("DROP SCHEMA")
          return
        }
        if (tok[1] == "alter" && tok[2] == "schema") {
          for (k = 3; k <= n; k++) {
            if (tok[k] == "rename") {
              add_violation("ALTER SCHEMA ... RENAME")
            }
          }
          return
        }
        if (tok[1] == "drop" && (tok[2] == "database" || (tok[2] == "if" && tok[3] == "exists" && tok[4] == "database"))) {
          add_violation("DROP DATABASE")
          return
        }
        if (tok[1] == "execute") {
          add_violation("DYNAMIC EXECUTE")
          return
        }

        # PL/pgSQL DO block inspection
        if (tok[1] == "do") {
          found_do_lit = 0
          for (k = 2; k <= n; k++) {
            if (tok[k] ~ /^__str_lit_[0-9]+__$/) {
              lit_key = tok[k]
              sub(/^__str_lit_/, "", lit_key)
              sub(/__$/, "", lit_key)
              found_do_lit = 1
              inspect_do_plpgsql_body(lit_pool[lit_key + 0], do_depth)
            }
          }
          if (!found_do_lit) {
            add_violation("MALFORMED DO BLOCK")
          }
          return
        }

        # Rule 1: DROP [IF EXISTS] TABLE
        if (tok[1] == "drop" && (tok[2] == "table" || (tok[2] == "if" && tok[3] == "exists" && tok[4] == "table"))) {
          add_violation("DROP TABLE")
          return
        }

        # Rule 2: TRUNCATE
        if (tok[1] == "truncate") {
          add_violation("TRUNCATE")
          return
        }

        # Rule 3: DROP TYPE / ALTER TYPE ... RENAME VALUE / RENAME TO
        if (tok[1] == "drop" && (tok[2] == "type" || (tok[2] == "if" && tok[3] == "exists" && tok[4] == "type"))) {
          add_violation("DROP TYPE")
          return
        }
        if (tok[1] == "alter" && tok[2] == "type") {
          for (k = 3; k <= n; k++) {
            if (tok[k] == "rename" && (tok[k + 1] == "value" || tok[k + 1] == "to")) {
              add_violation("ALTER TYPE ... RENAME")
            }
          }
          return
        }

        # Rules 4..8: ALTER TABLE [IF EXISTS] [ONLY] <table_name> <actions...>
        if (tok[1] == "alter" && tok[2] == "table") {
          idx = 3
          if (tok[idx] == "if" && tok[idx + 1] == "exists") idx += 2
          if (tok[idx] == "only") idx++
          idx++
          while (idx <= n && (tok[idx] == "." || substr(tok[idx - 1], length(tok[idx - 1]), 1) == "." || substr(tok[idx], 1, 1) == ".")) {
            idx++
          }

          actions_str = ""
          for (k = idx; k <= n; k++) {
            actions_str = (actions_str == "" ? tok[k] : actions_str " " tok[k])
          }
          c_count = split_top_level_commas(actions_str, clauses)
          for (c_idx = 1; c_idx <= c_count; c_idx++) {
            analyze_alter_action(clauses[c_idx])
          }
        }
      }

      {
        full_sql = full_sql $0 "\n"
      }

      END {
        # Top-level character-state lexer
        # state: 0=NORMAL, 1=LINE_COMMENT, 2=SINGLE_QUOTE, 3=DOUBLE_QUOTE, 4=DOLLAR_QUOTE
        state = 0
        block_depth = 0
        approved_by_top_comment = 0
        line_cmt_buf = ""
        lit_buf = ""
        ident_buf = ""
        dollar_delim = ""
        dollar_dlen = 0
        lit_count = 0
        lex_error_msg = ""
        lexed = ""
        len = length(full_sql)
        i = 1

        while (i <= len) {
          c = substr(full_sql, i, 1)
          c2 = (i < len) ? substr(full_sql, i + 1, 1) : ""

          if (block_depth > 0) {
            if (c == "/" && c2 == "*") {
              block_depth++
              i += 2
              continue
            }
            if (c == "*" && c2 == "/") {
              block_depth--
              if (block_depth == 0) {
                lexed = lexed " "
              }
              i += 2
              continue
            }
            i++
            continue
          }

          if (state == 1) {
            if (c == "\n") {
              if (index(line_cmt_buf, "expand-contract-approved") > 0) {
                approved_by_top_comment = 1
              }
              line_cmt_buf = ""
              state = 0
              lexed = lexed " "
            } else {
              line_cmt_buf = line_cmt_buf c
            }
            i++
            continue
          }

          if (state == 2) {
            if (c == "\047") {
              if (c2 == "\047") {
                lit_buf = lit_buf "\047"
                i += 2
                continue
              }
              state = 0
              lit_id = ++lit_count
              lit_pool[lit_id] = lit_buf
              lit_buf = ""
              lexed = lexed " __str_lit_" lit_id "__ "
              i++
              continue
            }
            lit_buf = lit_buf c
            i++
            continue
          }

          if (state == 3) {
            if (c == "\"") {
              if (c2 == "\"") {
                ident_buf = ident_buf "_"
                i += 2
                continue
              }
              state = 0
              gsub(/[^a-zA-Z0-9_]/, "_", ident_buf)
              lexed = lexed " qident_" tolower(ident_buf) " "
              ident_buf = ""
              i++
              continue
            }
            ident_buf = ident_buf c
            i++
            continue
          }

          if (state == 4) {
            if (substr(full_sql, i, dollar_dlen) == dollar_delim) {
              state = 0
              lit_id = ++lit_count
              lit_pool[lit_id] = lit_buf
              lit_buf = ""
              lexed = lexed " __str_lit_" lit_id "__ "
              i += dollar_dlen
              continue
            }
            lit_buf = lit_buf c
            i++
            continue
          }

          # NORMAL top-level state (block_depth == 0 && state == 0)
          if (c == "-" && c2 == "-") {
            state = 1
            line_cmt_buf = ""
            i += 2
            continue
          }
          if (c == "/" && c2 == "*") {
            block_depth = 1
            i += 2
            continue
          }
          if (c == "\047") {
            state = 2
            lit_buf = ""
            i++
            continue
          }
          if (c == "\"") {
            state = 3
            ident_buf = ""
            i++
            continue
          }
          if (c == "$") {
            dollar_delim = match_dollar_delim(full_sql, i, len)
            if (dollar_delim != "") {
              state = 4
              dollar_dlen = length(dollar_delim)
              lit_buf = ""
              i += dollar_dlen
              continue
            }
          }

          if (c == "(" || c == ")" || c == "," || c == ";") {
            lexed = lexed " " c " "
          } else {
            lexed = lexed tolower(c)
          }
          i++
        }

        if (state == 1 && index(line_cmt_buf, "expand-contract-approved") > 0) {
          approved_by_top_comment = 1
        }

        if (block_depth > 0) {
          print "UNCLOSED_BLOCK_COMMENT"
          exit 2
        }
        if (state == 2) {
          print "UNCLOSED_STRING_LITERAL"
          exit 2
        }
        if (state == 3) {
          print "UNCLOSED_QUOTED_IDENTIFIER"
          exit 2
        }
        if (state == 4) {
          print "UNCLOSED_DOLLAR_QUOTE"
          exit 2
        }

        s_count = split(lexed, stmts, ";")
        for (s_idx = 1; s_idx <= s_count; s_idx++) {
          analyze_statement(stmts[s_idx], 0)
        }

        if (lex_error_msg != "") {
          print lex_error_msg
          exit 2
        }

        if (approved_by_top_comment == 1) {
          exit 4
        }

        if (v_count > 0) {
          out_msg = violations[1]
          for (v_i = 2; v_i <= v_count; v_i++) {
            out_msg = out_msg ", " violations[v_i]
          }
          print out_msg
          exit 3
        }
        exit 0
      }
    ' <<< "${sql_raw}"
  )"
  awk_rc=$?
  set -e

  if [[ "${awk_rc}" -eq 0 ]]; then
    printf '[migration-safety] PASS (additive backward-compatible SQL): %s\n' "${sql_label}"
    return 0
  elif [[ "${awk_rc}" -eq 4 ]]; then
    printf '[migration-safety] APPROVED (%s top-level comment verified): %s\n' "${APPROVAL_MARKER}" "${sql_label}"
    return 0
  elif [[ "${awk_rc}" -eq 2 ]]; then
    printf '[migration-safety] ERROR: Malformed SQL lexical state (%s) in %s — failing closed!\n' \
      "${awk_out}" "${sql_label}" >&2
    return 1
  else
    printf '[migration-safety] ERROR: Non-backward-compatible SQL (%s) detected in %s!\n' \
      "${awk_out}" "${sql_label}" >&2
    printf '  -> Use additive Expand-and-Contract migrations so :previous containers remain rollback-safe,\n' >&2
    printf '     or add a top-level "%s" SQL comment after verifying previous release compatibility.\n' \
      "${APPROVAL_MARKER}" >&2
    return 1
  fi
}

VIOLATIONS=0

if (( ${#EXPLICIT_FILES[@]} > 0 )); then
  for sql_file in "${EXPLICIT_FILES[@]}"; do
    if [[ ! -f "${sql_file}" || ! -r "${sql_file}" ]]; then
      die_gate "Explicit migration file '${sql_file}' does not exist or is not readable."
    fi
    file_content=""
    file_content="$(cat "${sql_file}")"
    if ! analyze_sql_payload "${sql_file}" "${file_content}"; then
      VIOLATIONS=$(( VIOLATIONS + 1 ))
    fi
  done
else
  git rev-parse --git-dir >/dev/null 2>&1 || die_gate "Not inside a Git repository."

  if ! git rev-parse --verify "${BASE_REF}^{commit}" >/dev/null 2>&1; then
    if [[ "${BASE_REF}" == "origin/main" ]]; then
      git fetch --no-tags origin "+refs/heads/main:refs/remotes/origin/main" --depth=100 >/dev/null 2>&1 || true
    fi
  fi

  if ! git rev-parse --verify "${BASE_REF}^{commit}" >/dev/null 2>&1; then
    die_gate "Unable to resolve base git commit ref '${BASE_REF}'."
  fi

  if ! git rev-parse --verify "${TARGET_REF}^{commit}" >/dev/null 2>&1; then
    die_gate "Unable to resolve target git commit ref '${TARGET_REF}'."
  fi

  MERGE_BASE=""
  if ! MERGE_BASE="$(git merge-base "${BASE_REF}" "${TARGET_REF}")" || [[ -z "${MERGE_BASE}" ]]; then
    die_gate "Unable to compute git merge-base between '${BASE_REF}' and '${TARGET_REF}'."
  fi

  DIFF_OUT=""
  if ! DIFF_OUT="$(git diff -M --find-copies --name-status "${MERGE_BASE}..${TARGET_REF}" -- 'apps/api/prisma/migrations')"; then
    die_gate "git diff failed inspecting apps/api/prisma/migrations across ${MERGE_BASE}..${TARGET_REF}."
  fi

  if [[ -z "${DIFF_OUT}" ]]; then
    printf '[migration-safety] No new or modified Prisma migrations across %s..%s — OK.\n' \
      "${BASE_REF}" "${TARGET_REF}"
    exit 0
  fi

  ADDED_SQL_PATHS=()
  while IFS=$'\t' read -r status path1 path2; do
    [[ -z "${status}" ]] && continue
    is_mig_artifact=0
    if [[ "${path1:-}" == */migration.sql || "${path1:-}" == */migration_lock.toml || "${path2:-}" == */migration.sql || "${path2:-}" == */migration_lock.toml ]]; then
      is_mig_artifact=1
    fi

    if [[ "${is_mig_artifact}" -eq 1 ]]; then
      if [[ "${status}" != "A" ]]; then
        printf '[migration-safety] ERROR: Historical Prisma migration artifact modified/renamed/deleted (%s %s %s) vs %s!\n' \
          "${status}" "${path1:-}" "${path2:-}" "${BASE_REF}" >&2
        printf '  -> Applied Prisma migrations are strictly immutable; create a new forward migration instead.\n' >&2
        VIOLATIONS=$(( VIOLATIONS + 1 ))
      elif [[ "${path1}" == apps/api/prisma/migrations/*/migration.sql ]]; then
        ADDED_SQL_PATHS+=("${path1}")
      fi
    fi
  done <<< "${DIFF_OUT}"

  for added_path in "${ADDED_SQL_PATHS[@]}"; do
    blob_sql=""
    if ! blob_sql="$(git show "${TARGET_REF}:${added_path}")"; then
      die_gate "Failed reading '${TARGET_REF}:${added_path}' via git show."
    fi
    if ! analyze_sql_payload "${TARGET_REF}:${added_path}" "${blob_sql}"; then
      VIOLATIONS=$(( VIOLATIONS + 1 ))
    fi
  done
fi

if (( VIOLATIONS > 0 )); then
  printf '[migration-safety] FAILED with %d migration safety violation(s).\n' "${VIOLATIONS}" >&2
  exit 1
fi

echo "[migration-safety] All inspected Prisma migration files passed backward-compatibility checks."
