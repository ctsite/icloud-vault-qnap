#!/bin/sh
#
# IcloudVault.sh - the service script of Vault for iCloud for QNAP.
#
# start: publish the management page (web/) and its manager (bin/, a CGI) on
#        QTS's administration web server, install the icons, and let the
#        manager finish what a package upgrade started (resume).
# stop:  take the page off the web server.
#
# Neither touches the container: Vault for iCloud runs on Docker's restart
# policy, so stopping, upgrading or removing the package never stops it, and
# nothing of the package runs in the background.

CONF="/etc/config/qpkg.conf"
QPKG_NAME="IcloudVault"
QPKG_ROOT=$(/sbin/getcfg "$QPKG_NAME" Install_Path -f "$CONF")
if [ -z "$QPKG_ROOT" ]; then
	QPKG_ROOT=$(cd "$(dirname "$0")" && pwd)
fi
WEB_DIR="${QPKG_ROOT}/web"
BIN_DIR="${QPKG_ROOT}/bin"
MANAGER="${BIN_DIR}/icloud-vault-manager"
DATA_DIR="${QPKG_ROOT}/data"
APACHE_CONF_NAME="apache-icloud-vault.conf"
RSS_IMG_DIR="/home/httpd/RSS/images"

# --- Helpers (defined before use) ---

log() {
	/sbin/log_tool -t"${2:-0}" -uSystem -p127.0.0.1 -mlocalhost -a "[$QPKG_NAME] $1" >/dev/null 2>&1
}

# The web server runs the manager as admin (uid 0): only root may change the
# program and the page. data/ holds the jobs and the session cache: root only.
fix_permissions() {
	chown -R -h 0:0 "$BIN_DIR" "$WEB_DIR" 2>/dev/null
	chmod 755 "${QPKG_ROOT}/IcloudVault.sh" "$BIN_DIR" "$MANAGER" 2>/dev/null
	if [ -d "$WEB_DIR" ]; then
		find "$WEB_DIR" -type d -exec chmod 755 {} + 2>/dev/null
		find "$WEB_DIR" -type f -exec chmod 644 {} + 2>/dev/null
	fi
	mkdir -p "$DATA_DIR"
	chown 0:0 "$DATA_DIR" 2>/dev/null
	chmod 700 "$DATA_DIR"
}

apache_conf_dirs() {
	for dir in \
		"/etc/default_config/apache/extra" \
		"/usr/local/apache/conf/extra" \
		"/etc/apache/extra"
	do
		[ -d "$dir" ] && echo "$dir"
	done
}

# ScriptAlias maps /IcloudVault/api/<path> to the manager with <path> as
# PATH_INFO; it comes before the Alias of the page, which would match it too.
# The page is served as static files only: every handler that could execute a
# file is taken away from web/. The service's requests carry its token in
# Authorization, which a CGI only sees when it is passed on explicitly.
emit_apache_conf() {
	cat <<CONFEOF
# Vault for iCloud for QNAP - the management page and its manager
ScriptAlias /IcloudVault/api "${MANAGER}"
Alias /IcloudVault "${WEB_DIR}"
<IfModule mod_proxy.c>
    ProxyPass /IcloudVault !
</IfModule>
<Directory "${BIN_DIR}">
    AllowOverride None
    Options None
    Require all denied
    <Files "icloud-vault-manager">
        Options +ExecCGI
        SetHandler cgi-script
        Require all granted
    </Files>
    <IfModule mod_version.c>
        <IfVersion >= 2.4.13>
            CGIPassAuth On
        </IfVersion>
    </IfModule>
</Directory>
<Location "/IcloudVault/api/service/">
    <IfModule mod_setenvif.c>
        SetEnvIf Authorization "(.+)" HTTP_AUTHORIZATION=\$1
    </IfModule>
</Location>
<Directory "${WEB_DIR}">
    AllowOverride None
    Require all granted
    Options None
    AcceptPathInfo Off
    DirectoryIndex index.html
    RemoveHandler .cgi .pl .py .sh .shtml .php .php3 .php4 .php5 .phtml .phps
    RemoveType .php .php3 .php4 .php5 .phtml .phps .shtml
    <FilesMatch ".">
        SetHandler default-handler
    </FilesMatch>
    <IfModule mod_headers.c>
        Header always set X-Content-Type-Options "nosniff"
        Header always set Referrer-Policy "same-origin"
        Header always set Content-Security-Policy "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"
        <FilesMatch "\.(html|js|css|json)$">
            Header set Cache-Control "no-cache"
        </FilesMatch>
    </IfModule>
</Directory>
CONFEOF
}

write_apache_conf() {
	written=0
	for dir in $(apache_conf_dirs); do
		emit_apache_conf > "$dir/$APACHE_CONF_NAME"
		written=1
	done
	if [ "$written" -ne 1 ]; then
		mkdir -p "/etc/default_config/apache/extra"
		emit_apache_conf > "/etc/default_config/apache/extra/$APACHE_CONF_NAME"
	fi
}

remove_apache_conf() {
	for dir in $(apache_conf_dirs); do
		rm -f "$dir/$APACHE_CONF_NAME"
	done
}

# The administration web servers' own check of their configuration, with this
# package's file in it. A server that is not installed passes.
apache_conf_ok() {
	if [ -x /usr/local/apache/bin/apache_proxy ] && [ -f /etc/apache-sys-proxy.conf ]; then
		/usr/local/apache/bin/apache_proxy -t -f /etc/apache-sys-proxy.conf >/dev/null 2>&1 || return 1
	fi
	if [ -x /usr/local/apache/bin/apache_proxys ] && [ -f /etc/apache-sys-proxy-ssl.conf ]; then
		/usr/local/apache/bin/apache_proxys -t -f /etc/apache-sys-proxy-ssl.conf >/dev/null 2>&1 || return 1
	fi
	return 0
}

# Only the administration servers (8080/443) serve the page, and only running
# ones are reloaded: "-k graceful" would start a server that is off (the HTTPS
# one when HTTPS is turned off in QTS).
reload_admin_web() {
	if [ -f /etc/apache-sys-proxy.conf ] && pidof apache_proxy >/dev/null 2>&1; then
		/usr/local/apache/bin/apache_proxy -k graceful -f /etc/apache-sys-proxy.conf >/dev/null 2>&1
	fi
	if [ -f /etc/apache-sys-proxy-ssl.conf ] && pidof apache_proxys >/dev/null 2>&1; then
		/usr/local/apache/bin/apache_proxys -k graceful -f /etc/apache-sys-proxy-ssl.conf >/dev/null 2>&1
	fi
}

install_icons() {
	[ -d "$RSS_IMG_DIR" ] || return 0
	for suffix in "" "_80" "_gray"; do
		src="${QPKG_ROOT}/.qpkg_icon${suffix}.gif"
		if [ -f "$src" ]; then
			cp -f "$src" "${RSS_IMG_DIR}/${QPKG_NAME}${suffix}.gif"
			cp -f "$src" "${RSS_IMG_DIR}/${QPKG_NAME}${suffix}.png"
		fi
	done
	icon256="${QPKG_ROOT}/.qpkg_icon_256.png"
	if [ -f "$icon256" ]; then
		cp -f "$icon256" "${RSS_IMG_DIR}/${QPKG_NAME}_256.png"
		cp -f "$icon256" "${RSS_IMG_DIR}/${QPKG_NAME}_256.gif"
	fi
}

remove_icons() {
	for suffix in "" "_80" "_gray" "_256"; do
		rm -f "${RSS_IMG_DIR}/${QPKG_NAME}${suffix}.gif" "${RSS_IMG_DIR}/${QPKG_NAME}${suffix}.png"
	done
}

# --- Main ---

case "$1" in
	start)
		ENABLED=$(/sbin/getcfg "$QPKG_NAME" Enable -u -d FALSE -f "$CONF")
		if [ "$ENABLED" != "TRUE" ]; then
			echo "$QPKG_NAME is disabled."
			exit 1
		fi
		fix_permissions
		install_icons
		# Never leave QTS's own web server with a configuration it refuses because
		# of this package: its check runs without the page's file, then with it,
		# and only a check that passed without and fails with it takes the page
		# off again. (A refusal that has nothing to do with this package is QTS's.)
		remove_apache_conf
		baseline=0
		apache_conf_ok || baseline=1
		write_apache_conf
		if [ "$baseline" -eq 0 ] && ! apache_conf_ok; then
			remove_apache_conf
			log "the web server refused the page's configuration; the page is not published" 2
			echo "$QPKG_NAME: the web server refused the configuration."
			exit 1
		fi
		/sbin/setcfg "$QPKG_NAME" Web_Port -1 -f "$CONF"
		reload_admin_web
		# A package upgrade (and "upgrade everything") continues with this version.
		"$MANAGER" resume >/dev/null 2>&1
		log "started ($("$MANAGER" --version 2>/dev/null))"
		echo "$QPKG_NAME started."
		;;

	stop)
		remove_apache_conf
		reload_admin_web
		log "stopped; Vault for iCloud keeps running"
		echo "$QPKG_NAME stopped."
		;;

	restart)
		/bin/sh "$0" stop
		sleep 1
		/bin/sh "$0" start
		;;

	status)
		"$MANAGER" --version 2>/dev/null || echo "manager: missing (${MANAGER})"
		echo "install: ${QPKG_ROOT}"
		for dir in $(apache_conf_dirs); do
			if [ -f "$dir/$APACHE_CONF_NAME" ]; then
				echo "page:    published (${dir}/${APACHE_CONF_NAME})"
			fi
		done
		;;

	# Used by package_routines before the package is removed. The container, the
	# one an upgrade keeps aside and their folders are left as they are.
	remove)
		remove_apache_conf
		remove_icons
		reload_admin_web
		log "removed; the container of Vault for iCloud and its folders are kept"
		;;

	*)
		echo "Usage: $0 {start|stop|restart|status}"
		exit 1
		;;
esac

exit 0
