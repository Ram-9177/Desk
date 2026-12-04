#!/usr/bin/env bash
# Email an alert through the AWS alert topic (SNS one-desk-alerts; whoever confirmed its subscription gets it).
#   deploy/alert.sh "<subject>" "<message>"
# Signed with the server's own temporary AWS keys, like the backup; the server may publish to this one topic and nothing else.
# Set ALERT_TOPIC in .env to use another topic. Never fails the caller: an alert that cannot be sent is only logged.
cd "$(dirname "$0")/.." || exit 0
TOPIC=$(sed -n 's/^ALERT_TOPIC=//p' .env 2>/dev/null | tail -1)
TOPIC=${TOPIC:-arn:aws:sns:ap-south-1:973122996770:one-desk-alerts}
REGION=$(echo "$TOPIC" | cut -d: -f4)
subject=$(printf '%s' "ONE Desk: ${1:-alert}" | cut -c1-99)
message="${2:-} (server $(hostname), $(date -u +'%F %T') UTC)"
tok=$(curl -sf -m 5 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 300' http://169.254.169.254/latest/api/token) || exit 0
role=$(curl -sf -m 5 -H "X-aws-ec2-metadata-token: $tok" http://169.254.169.254/latest/meta-data/iam/security-credentials/) || exit 0
creds=$(curl -sf -m 5 -H "X-aws-ec2-metadata-token: $tok" "http://169.254.169.254/latest/meta-data/iam/security-credentials/$role") || exit 0
python3 -I -c '
import json, sys
c = json.loads(sys.argv[1])
print("user = \"%s:%s\"" % (c["AccessKeyId"], c["SecretAccessKey"]))
print("header = \"x-amz-security-token: %s\"" % c["Token"])' "$creds" |
  curl -sS -f -m 20 -K - --aws-sigv4 "aws:amz:$REGION:sns" -o /dev/null \
    --data-urlencode Action=Publish --data-urlencode Version=2010-03-31 --data-urlencode "TopicArn=$TOPIC" \
    --data-urlencode "Subject=$subject" --data-urlencode "Message=$message" "https://sns.$REGION.amazonaws.com/" ||
  echo "$(date -u +'%F %T') alert not sent: $subject" >&2
exit 0
