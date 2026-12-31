#!/bin/bash
#

set -e

function numver {
	echo "$1" | awk -F. '{print $1*10000 + $2*100 + $3}';
}

function debug {
	./gradlew installDebug
	 exit
}

cd /home/erapetti/claude/timbre/android

VERSIONID=$( awk -F= '$1=="versionCode" {print $2}' timbre.properties )
SEMVER=$( awk -F= '$1=="versionName" {print $2}' timbre.properties )


export ANDROID_HOME=/home/erapetti/Android/Sdk

# debug


echo Versión actual: VERSIONID=$VERSIONID SEMVER=$SEMVER

NEWVERSIONID=$(( VERSIONID + 1))
NEWSEMVER=$( echo "$SEMVER" | awk -F. '{print $1"."$2"."($3+1)}' )

echo -n "Nueva semver [$NEWSEMVER]: "
read op

if [ -n "$op" ]
then
	NEWSEMVER=$op
fi

if ! echo "$NEWSEMVER" | grep -q '^[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*$'
then
	echo 'ABORT: Error de formato, semver tiene que ser #.#.#'
	exit 1
fi

if [ $(numver $NEWSEMVER) -le $(numver $SEMVER) ]
then
	echo ABORT: La nueva semver tiene que ser mayor que $SEMVER
	exit 1
fi

echo Nueva versión: NEWVERSIONID=$NEWVERSIONID SEMVER=$NEWSEMVER

sed -i 's/^versionCode=.*/versionCode='$NEWVERSIONID'/; s/^versionName=.*/versionName='$NEWSEMVER'/' timbre.properties



./gradlew assembleRelease


HASH=$( sha256sum app/build/outputs/apk/release/app-release.apk | cut '-d ' -f1 )

cat > app/build/outputs/apk/release/latest.json << EOT1
{
  "version_code": $NEWVERSIONID,
  "version_name": "$NEWSEMVER",
  "url": "https://timbre.rapetti.name/app/timbre-$NEWVERSIONID.apk",
  "sha256": "$HASH",
  "min_supported_version_code": $VERSIONID,
  "changelog": "Nueva versión"
}
EOT1

scp app/build/outputs/apk/release/app-release.apk app.rapetti.name:/var/www/html/timbre/timbre-$NEWVERSIONID.apk
scp app/build/outputs/apk/release/latest.json app.rapetti.name:/var/www/html/timbre/latest.json

exit 0
