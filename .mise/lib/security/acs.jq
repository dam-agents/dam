# The RHACS policy "Block Critical CVE older than 180 days" on the cluster: a
# deploy is refused for an image with a fixable CVE of CVSS 9.0 or more that was
# published more than 180 days ago, whatever severity Trivy gives it (#7713).
# Trivy rated the coredns CVE that blocked the gateway HIGH, with CVSS 9.8.

def acs_block_after_days: 180;
# A finding is flagged this many days before RHACS blocks it.
def acs_warn_days: 30;

def acs_day: . + "T00:00:00Z" | fromdateiso8601;

# The day RHACS starts to block the finding (YYYY-MM-DD), or null when the rule
# never applies to it: no fix, no CVSS score of 9.0 or more, or no publish date.
# A date in any other shape counts as none, so it cannot fail the whole summary.
def acs_blocks_on:
  if (.fixed // "") != "" and (.cvss // 0) >= 9.0
    and (.published | type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}$"))
  then .published | acs_day + acs_block_after_days * 86400 | strftime("%Y-%m-%d")
  else null end;

# The finding is blocked on $now (epoch seconds), or will be within acs_warn_days.
def acs_flagged($now):
  acs_blocks_on as $on
  | $on != null and ($on | acs_day) <= $now + acs_warn_days * 86400;
