#!/bin/bash
# bin/yomi in the first-run lane's fresh copy of the checkout: the real helper
# ($YOMI_REAL), except in the ways a first run can go wrong. Every call is
# appended to $YOMI_FAKE_LOG, so the lane can count restarts.
#
# Capture is always aimed at $YOMI_TEST_WINDOW, a window on the invisible
# display: a first run has no config, so the app asks for its default target,
# and that is the user's own Kindle if it is open.
#
#   YOMI_FAKE=wrap         the real helper
#   YOMI_FAKE=denied       no Screen Recording: the check says so, capture fails
#   YOMI_FAKE=refuse-once  the first capture is refused, as a rebuilt helper's is
#   YOMI_FAKE=slow         the first read waits $YOMI_FAKE_DELAY s, as a new
#                          helper's does while Vision compiles its model
#   YOMI_FAKE=switch       the real helper, refused (and retrying, as the real
#                          one does) while $YOMI_FAKE_LOG.denied exists
#
# With YOMI_FAKE_EVENTS set, the Shift listener is that file followed: a press
# is a line a test appends, not a key on the user's keyboard. YOMI_FAKE_APPS is
# the list of windows to choose from, in place of the user's own.
set -u
echo "$*" >> "${YOMI_FAKE_LOG:-/dev/null}"
MODE="${YOMI_FAKE:-wrap}"
DECLINED="SCStreamErrorDomain Code=-3801 \"The user declined TCCs for application, window, display capture\""

if [ "$MODE" = switch ] && [ -e "$YOMI_FAKE_LOG.denied" ]; then
  case " $* " in
    *" --check-permission "*) echo '{"screenRecording":false}'; exit 3 ;;
  esac
fi

if [ -n "${YOMI_FAKE_EVENTS:-}" ]; then
  case " $* " in *" --events "*) exec tail -n 0 -F "$YOMI_FAKE_EVENTS" ;; esac
fi

case " $* " in
  # Never for real: it would put this Electron in the user's own list.
  *" --request-permission "*) echo '{"screenRecording":false}'; exit 3 ;;
  *" --list-all "*) if [ -n "${YOMI_FAKE_APPS:-}" ]; then echo "$YOMI_FAKE_APPS"; exit 0; fi ;;
esac

watching=0
for a in "$@"; do [ "$a" = --watch ] && watching=1; done

if [ "$MODE" = denied ]; then
  case " $* " in
    *" --check-permission "*) echo '{"screenRecording":false}'; exit 3 ;;
  esac
  if [ $watching = 1 ]; then echo "capture failed (1x): $DECLINED" >&2; exit 1; fi
fi

if [ $watching = 1 ]; then
  if [ "$MODE" = refuse-once ] && [ ! -e "$YOMI_FAKE_LOG.refused" ]; then
    touch "$YOMI_FAKE_LOG.refused"
    echo "capture failed (1x): $DECLINED" >&2
    exit 1
  fi
  if [ "$MODE" = slow ] && [ ! -e "$YOMI_FAKE_LOG.slow" ]; then
    touch "$YOMI_FAKE_LOG.slow"
    sleep "${YOMI_FAKE_DELAY:-8}"
  fi
  # The target the app asked for, replaced by the stage window.
  args=()
  skip=0
  for a in "$@"; do
    if [ $skip = 1 ]; then skip=0; continue; fi
    case "$a" in --bundle|--app|--window) skip=1; continue ;; esac
    args+=("$a")
  done
  if [ "$MODE" = switch ]; then
    real=
    trap '[ -n "$real" ] && kill "$real" 2>/dev/null; exit 0' TERM EXIT
    while true; do
      if [ -e "$YOMI_FAKE_LOG.denied" ]; then
        [ -n "$real" ] && kill "$real" 2>/dev/null
        real=
        echo "capture failed (1x, retrying): $DECLINED" >&2
        while [ -e "$YOMI_FAKE_LOG.denied" ]; do sleep 0.2; done
        echo "capture recovered after 5 failure(s)" >&2
      fi
      if [ -z "$real" ]; then
        "$YOMI_REAL" "${args[@]}" --window "$YOMI_TEST_WINDOW" &
        real=$!
      fi
      sleep 0.2
    done
  fi
  exec "$YOMI_REAL" "${args[@]}" --window "$YOMI_TEST_WINDOW"
fi
exec "$YOMI_REAL" "$@"
