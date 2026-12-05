#!/bin/sh
# Builds the QPKG on a Linux machine with Docker (a QNAP NAS with Container
# Station is one): every step runs in a throwaway container, so nothing is
# installed on the machine itself.
#
#   scripts/build-qpkg.sh [--source TAR] [--out DIR] [--test] [--skip-web] [--skip-manager]
#
#   1. the management page (web/), in node:24-alpine3.24: npm ci, npm run build
#   2. the manager, in rust:1.99-alpine3.24: a static x86_64 (musl) program,
#      with the unit and integration tests first when --test is given
#      (--skip-web, --skip-manager: reuse the page or the program of the last
#      build in OUT)
#   3. the package, in alpine:3.24 with QDK (qnap-dev/QDK at a fixed commit):
#      qbuild --build-arch x86_64, then the package is unpacked again and
#      checked as its own installer reads it: the header's lengths, the QPKG
#      trailer, the files and modes, the scripts with `sh -n`, the program's
#      version and that it is static
#
# The source is the committed tree: --source names a tar of it (git archive
# HEAD), else this checkout is archived with git. Everything is copied into
# the containers with normal modes, so the modes of a network share do not
# matter. The result is OUT/icloud-vault-qnap_<version>_x86_64.qpkg with its
# .sha256 and the check's output (check.txt).
#
# Environment (all optional):
#   DOCKER                the docker program (default: docker)
#   ICVQ_CACHE_DIR        a folder for npm's and cargo's caches (default: named
#                         volumes icvq-*)
#   ICVQ_DOCKER_RUN_ARGS  more `docker run` arguments, e.g. "--cpus 2 --memory 4g"
#   ICVQ_NAME_PREFIX      the containers' name prefix (default icvq-build);
#                         each is removed when it is done
#   ICVQ_DEFAULT_IMAGE, ICVQ_DEFAULT_DIGEST, ICVQ_SUPPORTED_IMAGES
#                         the service version built in (a new install's fallback)
#                         and the versions it can run (see manager/src/service.rs)
set -eu

top=$(cd "$(dirname "$0")/.." && pwd -P)
docker=${DOCKER:-docker}
prefix=${ICVQ_NAME_PREFIX:-icvq-build}
run_args=${ICVQ_DOCKER_RUN_ARGS:-}
node_image=node:24-alpine3.24
rust_image=rust:1.99-alpine3.24
base_image=alpine:3.24
# qnap-dev/QDK master on 2026-09-09 (QDK 2.5.3).
qdk_commit=b7b5f4c86ebe95b10a62d64725515e7cdcf4bb35
source=
out=$top/build
test=0
skip_web=0
skip_manager=0

need() {
    [ "$2" -ge 2 ] || { echo "build-qpkg: $1 needs a value" >&2; exit 2; }
}
while [ $# -gt 0 ]; do
    case "$1" in
    --source) need "$1" $#; source=$2; shift 2 ;;
    --out) need "$1" $#; out=$2; shift 2 ;;
    --test) test=1; shift ;;
    --skip-web) skip_web=1; shift ;;
    --skip-manager) skip_manager=1; shift ;;
    -h | --help) sed -n '2,34p' "$0"; exit 0 ;;
    *) echo "build-qpkg: unknown option $1" >&2; exit 2 ;;
    esac
done

mkdir -p "$out"
out=$(cd "$out" && pwd -P)
work=$out/work
rm -rf "$work"
mkdir -p "$work/stage" "$work/web" "$work/bin"
if [ -n "$source" ]; then
    cp "$source" "$work/source.tar"
else
    git -C "$top" archive --format=tar -o "$work/source.tar" HEAD
fi
version=$(tar -xOf "$work/source.tar" manager/Cargo.toml | sed -n 's/^version *= *"\(.*\)"/\1/p' | head -n 1)
[ -n "$version" ] || { echo "build-qpkg: no version in manager/Cargo.toml" >&2; exit 1; }
echo "build-qpkg: version $version" >&2

if [ -n "${ICVQ_CACHE_DIR:-}" ]; then
    mkdir -p "$ICVQ_CACHE_DIR/npm" "$ICVQ_CACHE_DIR/registry" "$ICVQ_CACHE_DIR/target"
    npm_cache=$ICVQ_CACHE_DIR/npm
    registry=$ICVQ_CACHE_DIR/registry
    target=$ICVQ_CACHE_DIR/target
else
    npm_cache=icvq-npm
    registry=icvq-registry
    target=icvq-target
fi

# 1. The page.
if [ "$skip_web" = 0 ]; then
    echo "build-qpkg: building the page" >&2
    # shellcheck disable=SC2086 # run_args is a list of words.
    $docker run --rm --init --name "$prefix-web-$$" $run_args \
        -v "$work:/w" -v "$npm_cache:/root/.npm" "$node_image" sh -euc '
            mkdir /src && tar -C /src -xf /w/source.tar
            cd /src/web
            npm ci --no-audit --no-fund
            npm run build
            cp -R dist/. /w/web/'
elif [ -d "$out/web-dist" ]; then
    cp -R "$out/web-dist/." "$work/web/"
fi
[ -f "$work/web/index.html" ] || { echo "build-qpkg: the page was not built" >&2; exit 1; }
rm -rf "$out/web-dist" && cp -R "$work/web" "$out/web-dist"

# 2. The manager.
if [ "$skip_manager" = 1 ] && [ -f "$out/manager-bin" ]; then
    cp "$out/manager-bin" "$work/bin/icloud-vault-manager"
else
    echo "build-qpkg: building the manager" >&2
    tests=""
    if [ "$test" = 1 ]; then
        # The end-to-end tests use curl for the stand-in of GitHub, and switches only debug builds read.
        # They expect the manager's own defaults, so they are built without the release's
        # ICVQ_DEFAULT_* and ICVQ_SUPPORTED_IMAGES (an image pinned by digest is not in their
        # stand-in registry); the package's program below is built with them.
        tests="apk add --no-cache curl >/dev/null &&
            ICVQ_DEFAULT_IMAGE= ICVQ_DEFAULT_DIGEST= ICVQ_SUPPORTED_IMAGES= cargo test --locked"
    fi
    # shellcheck disable=SC2086 # run_args is a list of words.
    $docker run --rm --init --name "$prefix-manager-$$" $run_args \
        -v "$work:/w" -v "$registry:/usr/local/cargo/registry" -v "$target:/target" \
        -e CARGO_TARGET_DIR=/target -e CARGO_TERM_COLOR=never -e ICVQ_VERSION="$version" \
        -e ICVQ_DEFAULT_IMAGE="${ICVQ_DEFAULT_IMAGE:-}" -e ICVQ_DEFAULT_DIGEST="${ICVQ_DEFAULT_DIGEST:-}" \
        -e ICVQ_SUPPORTED_IMAGES="${ICVQ_SUPPORTED_IMAGES:-}" \
        ${CARGO_BUILD_JOBS:+-e CARGO_BUILD_JOBS="$CARGO_BUILD_JOBS"} \
        "$rust_image" sh -euc "
            mkdir /src && tar -C /src -xf /w/source.tar && cd /src
            ${tests:-true}
            cargo build --release --locked
            cp /target/release/icloud-vault-manager /w/bin/icloud-vault-manager"

fi
cp "$work/bin/icloud-vault-manager" "$out/manager-bin"

# 3. The package, and the check of what is in it.
echo "build-qpkg: packaging" >&2
# shellcheck disable=SC2086 # run_args is a list of words.
$docker run --rm --init --name "$prefix-qbuild-$$" $run_args \
    -v "$work:/w" -e VERSION="$version" -e QDK_COMMIT="$qdk_commit" "$base_image" sh -euc '
        # BusyBox keeps tar, gzip and the other tools: GNU tar changes modes with a call (fchmodat2) that some
        # kernels with Docker (QTS 5.x) refuse with EFAULT.
        apk add --no-cache bash rsync git file gcc musl-dev >/dev/null
        command -v hexdump >/dev/null || { echo "no hexdump" >&2; exit 1; }
        # QDK, as its InstallToUbuntu.sh installs it (without the encryption tool).
        git clone --quiet https://github.com/qnap-dev/QDK.git /qdk
        git -C /qdk checkout --quiet "$QDK_COMMIT"
        cp -R /qdk/shared /usr/share/QDK
        mkdir -p /etc/config
        sed -e "2d" /qdk/shared/qdk.conf > /etc/config/qdk.conf
        sed -i "2iQDK_PATH_P=/usr/share" /etc/config/qdk.conf
        # The tool that adds the package'"'"'s checksum trailer, as InstallToUbuntu.sh builds it.
        cc -O2 -o /usr/local/bin/qpkg_encrypt /qdk/src/qpkg_encrypt.c

        s=/w/stage
        mkdir -p $s/icons $s/shared $s/x86_64/bin
        cd /w && mkdir src && tar -C src -xf source.tar
        install -m 644 src/qpkg.cfg src/package_routines $s/
        sed -i "s/^QPKG_VER=.*/QPKG_VER=\"$VERSION\"/" $s/qpkg.cfg
        install -m 644 src/icons/IcloudVault.png src/icons/IcloudVault_80.png src/icons/IcloudVault_gray.png $s/icons/
        install -m 755 src/shared/IcloudVault.sh $s/shared/
        install -m 644 src/shared/.qpkg_icon_256.png $s/shared/
        # The licences: the package'"'"'s own and those of the crates the manager is built from (the
        # page carries the npm packages'"'"' and the fonts'"'"' in web/licenses/).
        mkdir -p $s/shared/licenses
        install -m 644 src/LICENSE-MIT src/LICENSE-APACHE src/licenses/rust-crates.txt $s/shared/licenses/
        mkdir -p $s/shared/web
        cp -R /w/web/. $s/shared/web/
        find $s/shared/web -type d -exec chmod 755 {} + && find $s/shared/web -type f -exec chmod 644 {} +
        install -m 755 /w/bin/icloud-vault-manager $s/x86_64/bin/
        file $s/x86_64/bin/icloud-vault-manager | grep -q "static" || { echo "the manager is not static" >&2; exit 1; }

        cd $s
        /usr/share/QDK/bin/qbuild --build-arch x86_64 --build-dir /w/out >/w/qbuild.log 2>&1 || { cat /w/qbuild.log >&2; exit 1; }
        pkg=/w/out/IcloudVault_${VERSION}_x86_64.qpkg
        [ -f "$pkg" ] || { cat /w/qbuild.log >&2; echo "no package" >&2; exit 1; }

        grep -q "command not found" /w/qbuild.log && { cat /w/qbuild.log >&2; exit 1; }
        # Unpack it as its own installer reads it: the lengths are in its header.
        head -c 65536 "$pkg" > /w/header
        sl=$(sed -n "s/^script_len=\([0-9]*\)\$/\1/p" /w/header | head -n 1)
        cl=$(sed -n "s/^offset=\$(\/usr\/bin\/expr \$script_len + \([0-9]*\))\$/\1/p" /w/header | head -n 1)
        dl=$(sed -n "s/^offset=\$(\/usr\/bin\/expr \$offset + \([0-9]*\))\$/\1/p" /w/header | head -n 1)
        [ -n "$sl" ] && [ -n "$cl" ] && [ -n "$dl" ] || { echo "cannot read the package header" >&2; exit 1; }
        mkdir -p /w/check/data
        tail -c +$((sl + 1)) "$pkg" | head -c "$cl" | tar -xO | tar -xz -C /w/check
        tail -c +$((sl + cl + 1)) "$pkg" | head -c "$dl" > /w/check/data.tar.gz
        tar -xzf /w/check/data.tar.gz -C /w/check/data
        tail -c 100 "$pkg" | tr -d "\000" | grep -q QNAPQPKG || { echo "no QPKG trailer" >&2; exit 1; }
        {
            echo "== package"
            ls -l "$pkg"
            echo "header $sl bytes, control $cl bytes, data $dl bytes; trailer: $(tail -c 100 "$pkg" | tr -d "\000" | tr -s " ")"
            echo "== qpkg.cfg"
            grep -v "^#" /w/check/qpkg.cfg | grep .
            echo "== files"
            (cd /w/check/data && find . -type f -exec stat -c "%A %s %n" {} + | sort -k3)
            echo "== scripts"
            sh -n /w/check/data/IcloudVault.sh && echo "IcloudVault.sh parses"
            sh -n /w/check/package_routines && echo "package_routines parses"
            head -c "$sl" "$pkg" | sh -n && echo "the package'"'"'s own installer parses"
            sh -n /w/check/qinstall.sh && echo "qinstall.sh parses"
            echo "== manager"
            m=/w/check/data/bin/icloud-vault-manager
            $m --version
            file $m
            # The release program as a CGI, with nothing around it: no session, no QTS, no Docker.
            cgi() {
                method=$1 path=$2
                shift 2
                env -i GATEWAY_INTERFACE=CGI/1.1 REQUEST_METHOD="$method" PATH_INFO="$path" HTTP_HOST=nas:8080 \
                    ICVQ_DATA=/tmp/icvq-data ICVQ_DOCKER_SOCK=/nonexistent.sock "$@" $m </dev/null | head -n 1
            }
            echo "session, no cookie: $(cgi GET /v1/session)"
            echo "session, a cookie QTS cannot check: $(cgi GET /v1/session HTTP_COOKIE=NAS_SID=x)"
            echo "a POST from elsewhere: $(cgi POST /v1/service/start HTTP_COOKIE=NAS_SID=x)"
            echo "the service without Docker: $(cgi GET /service/v1/info HTTP_AUTHORIZATION="Bearer $(printf %064d 0)")"
            echo "the tests'"'"' switches: $(env ICVQ_TEST_VERSION=9.9.9 $m --version)"
        } > /w/check.txt
        cat /w/check.txt
        grep -q "icloud-vault-manager $VERSION" /w/check.txt || { echo "the manager is not version $VERSION" >&2; exit 1; }
        for want in "no cookie: Status: 401" "cannot check: Status: 503" "from elsewhere: Status: 403" "without Docker: Status: 503" \
            "switches: icloud-vault-manager $VERSION"; do
            grep -q "$want" /w/check.txt || { echo "the release program did not answer: $want" >&2; exit 1; }
        done
        [ ! -e /w/check/data/data ] || { echo "runtime data in the package" >&2; exit 1; }
        cp "$pkg" "/w/icloud-vault-qnap_${VERSION}_x86_64.qpkg"'

name=icloud-vault-qnap_${version}_x86_64.qpkg
mv "$work/$name" "$out/$name"
mv "$work/check.txt" "$out/check.txt"
(cd "$out" && sha256sum "$name" > "$name.sha256" 2>/dev/null || shasum -a 256 "$name" > "$name.sha256")
rm -rf "$work"
echo "$out/$name"
