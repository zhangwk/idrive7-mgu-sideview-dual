#!/usr/bin/env python3
"""Publish a versioned GitHub Release and refresh the mgu-store catalog index.

Layout:
  v<version>  full assets and release notes from CHANGELOG.md
  catalog     mgu-store index with catalog.json and its icon assets

The token is read from GITHUB_TOKEN/GH_TOKEN, or prompted for without echo.
It is never printed or written to disk.
"""

import argparse
import getpass
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

REPO = 'zhangwk/idrive7-mgu-sideview-dual'
CATALOG_TAG = 'catalog'
VERSION_TAG_PREFIX = 'v'
API = 'https://api.github.com'
UPLOADS = 'https://uploads.github.com'
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DIST = os.path.join(ROOT, 'dist')
CHANGELOG = os.path.join(ROOT, 'CHANGELOG.md')
SEMVER = re.compile(r'^\d+\.\d+\.\d+$')

TOKEN = ''


def content_type_for(name):
    if name.endswith('.tgz') or name.endswith('.tar.gz'):
        return 'application/gzip'
    if name.endswith('.png'):
        return 'image/png'
    if name.endswith('.json'):
        return 'application/json'
    return 'application/octet-stream'


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def api(path, method='GET', payload=None, host=API, content_type=None,
        accept=None, allow_not_found=False):
    url = host + path
    data = None
    headers = {
        'Accept': accept or 'application/vnd.github+json',
        'Authorization': 'Bearer ' + TOKEN,
        'User-Agent': 'sideview-dual-release-uploader'
    }
    if payload is not None:
        if isinstance(payload, (dict, list)):
            data = json.dumps(payload).encode('utf-8')
            headers['Content-Type'] = content_type or 'application/json'
        elif isinstance(payload, bytes):
            data = payload
            headers['Content-Type'] = content_type or 'application/octet-stream'
        else:
            data = str(payload).encode('utf-8')
            headers['Content-Type'] = content_type or 'text/plain'
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            body = response.read()
            if not body:
                return None
            if accept == 'application/octet-stream':
                return body
            return json.loads(body)
    except urllib.error.HTTPError as err:
        detail = err.read().decode('utf-8', 'replace')
        if allow_not_found and err.code == 404:
            return None
        raise RuntimeError('%s %s failed: HTTP %d %s' %
                           (method, path, err.code, detail))


def release_notes(version):
    if not os.path.isfile(CHANGELOG):
        raise RuntimeError('missing changelog: ' + CHANGELOG)
    with open(CHANGELOG, 'r', encoding='utf-8') as handle:
        text = handle.read()
    pattern = re.compile(
        r'^##\s+\[?v?' + re.escape(version) + r'\]?(?:\s|$).*$',
        re.MULTILINE
    )
    match = pattern.search(text)
    if not match:
        raise RuntimeError('CHANGELOG.md has no section for version ' + version)
    rest = text[match.end():]
    next_heading = re.search(r'^##\s+', rest, re.MULTILINE)
    body = rest[:next_heading.start()] if next_heading else rest
    body = body.strip()
    if not body:
        raise RuntimeError('CHANGELOG.md section for version ' + version + ' is empty')
    return body


def load_release():
    catalog_path = os.path.join(DIST, 'catalog.json')
    if not os.path.isfile(catalog_path):
        raise RuntimeError('missing catalog: ' + catalog_path)
    with open(catalog_path, 'r', encoding='utf-8') as handle:
        catalog = json.load(handle)
    if catalog.get('schema') != 2:
        raise RuntimeError('catalog.json schema must be 2')
    components = catalog.get('components') or []
    if not components:
        raise RuntimeError('catalog.json has no components')

    versions = set()
    for component in components:
        version = component.get('version')
        if not isinstance(version, str) or not SEMVER.match(version):
            raise RuntimeError('invalid component version: ' + repr(version))
        versions.add(version)
    if len(versions) != 1:
        raise RuntimeError('catalog components must share one version')
    version = next(iter(versions))
    tag = VERSION_TAG_PREFIX + version
    prefix = 'https://github.com/%s/releases/download/%s/' % (REPO, tag)

    uploads = []
    icon_uploads = []
    for component in components:
        artifact = component.get('artifact') or {}
        name = artifact.get('name')
        if not isinstance(name, str) or not name:
            raise RuntimeError('component has no artifact name')
        path = os.path.join(DIST, name)
        if not os.path.isfile(path):
            raise RuntimeError('missing release asset: ' + path)
        size = os.path.getsize(path)
        if artifact.get('size') != size:
            raise RuntimeError('size mismatch for %s: catalog=%s file=%s' %
                               (name, artifact.get('size'), size))
        digest = sha256_file(path)
        if str(artifact.get('sha256', '')).lower() != digest:
            raise RuntimeError('sha256 mismatch for ' + name)
        expected_url = prefix + name
        if artifact.get('url') != expected_url:
            raise RuntimeError('artifact URL must be %s, got %s' %
                               (expected_url, artifact.get('url')))
        uploads.append((name, path, content_type_for(name)))

        icon = component.get('icon')
        if isinstance(icon, str) and icon and not icon.startswith('https://'):
            icon_path = os.path.join(DIST, icon)
            if not os.path.isfile(icon_path):
                raise RuntimeError('missing icon asset: ' + icon_path)
            icon_sha = component.get('iconSha256')
            if icon_sha and str(icon_sha).lower() != sha256_file(icon_path):
                raise RuntimeError('iconSha256 mismatch for ' + icon)
            icon_uploads.append((icon, icon_path, content_type_for(icon)))

    uploads.extend(icon_uploads)
    uploads.append(('catalog.json', catalog_path, 'application/json'))
    uploads = unique_uploads(uploads)
    catalog_uploads = unique_uploads(icon_uploads + [
        ('catalog.json', catalog_path, 'application/json')
    ])
    return version, tag, uploads, catalog_uploads


def unique_uploads(uploads):
    seen = set()
    result = []
    for item in uploads:
        if item[0] not in seen:
            seen.add(item[0])
            result.append(item)
    return result


def ensure_release(tag, name, body, make_latest=None):
    release = api('/repos/%s/releases/tags/%s' % (REPO, tag), allow_not_found=True)
    if release:
        payload = {
            'name': name,
            'body': body,
            'draft': False,
            'prerelease': False
        }
        if make_latest is not None:
            payload['make_latest'] = 'true' if make_latest else 'false'
        return api('/repos/%s/releases/%d' % (REPO, release['id']),
                   method='PATCH', payload=payload)
    payload = {
        'tag_name': tag,
        'name': name,
        'body': body,
        'draft': False,
        'prerelease': False
    }
    if make_latest is not None:
        payload['make_latest'] = 'true' if make_latest else 'false'
    return api('/repos/%s/releases' % REPO, method='POST', payload=payload)


def replace_assets(release, uploads, delete_predicate, label):
    release_id = release['id']
    upload_names = set(item[0] for item in uploads)
    for asset in release.get('assets', []):
        name = asset.get('name', '')
        if name in upload_names or delete_predicate(name):
            print(label, 'delete', name)
            api('/repos/%s/releases/assets/%d' % (REPO, asset['id']),
                method='DELETE', allow_not_found=True)
    for name, path, content_type in uploads:
        with open(path, 'rb') as handle:
            payload = handle.read()
        query = urllib.parse.urlencode({'name': name})
        print(label, 'upload', name)
        api('/repos/%s/releases/%d/assets?%s' % (REPO, release_id, query),
            method='POST', payload=payload, host=UPLOADS,
            content_type=content_type)


def catalog_body(tag):
    return (
        'mgu-store catalog index for Side View Dual.\n\n'
        'Current version: `%s`\n'
        'Version release: https://github.com/%s/releases/tag/%s\n'
        'Changelog: https://github.com/%s/blob/main/CHANGELOG.md\n\n'
        'mgu-store reads `catalog.json` from this release. '
        'Install and update packages from the versioned release above.'
    ) % (tag, REPO, tag, REPO)


def verify_release(tag, expected_name, uploads, require_body):
    release = api('/repos/%s/releases/tags/%s' % (REPO, tag))
    if release.get('tag_name') != tag:
        raise RuntimeError('release tag mismatch for ' + tag)
    if release.get('name') != expected_name:
        raise RuntimeError('release name mismatch for ' + tag)
    if release.get('draft') or release.get('prerelease'):
        raise RuntimeError('release must be published: ' + tag)
    if require_body and not (release.get('body') or '').strip():
        raise RuntimeError('release notes are empty: ' + tag)
    actual = {}
    for asset in release.get('assets', []):
        actual[asset['name']] = asset
    expected = {}
    for name, path, unused_type in uploads:
        expected[name] = path
    if set(actual.keys()) != set(expected.keys()):
        raise RuntimeError('release asset list mismatch for %s: %s' %
                           (tag, sorted(actual.keys())))
    for name, path in expected.items():
        asset = actual[name]
        size = os.path.getsize(path)
        if asset.get('size') != size:
            raise RuntimeError('remote size mismatch for %s: %s != %s' %
                               (name, asset.get('size'), size))
        digest = asset.get('digest')
        if digest:
            expected_digest = 'sha256:' + sha256_file(path)
            if digest != expected_digest:
                raise RuntimeError('remote digest mismatch for ' + name)
    return release


def main(argv=None):
    global TOKEN
    parser = argparse.ArgumentParser(
        description='Publish a versioned release and refresh the mgu-store catalog index.'
    )
    parser.add_argument('--check', action='store_true',
                        help='validate dist assets and CHANGELOG.md without network access')
    args = parser.parse_args(argv)

    version, tag, version_uploads, catalog_uploads = load_release()
    notes = release_notes(version)

    if args.check:
        print('version', version)
        print('release', tag)
        print('notes bytes', len(notes.encode('utf-8')))
        for name, path, unused_type in version_uploads:
            print('version asset', name, os.path.getsize(path))
        for name, path, unused_type in catalog_uploads:
            print('catalog asset', name, os.path.getsize(path))
        return

    TOKEN = os.environ.get('GITHUB_TOKEN') or os.environ.get('GH_TOKEN')
    if not TOKEN:
        TOKEN = getpass.getpass('GitHub token: ')
    if not TOKEN:
        raise RuntimeError('empty GitHub token')

    version_release = ensure_release(tag, tag, notes, make_latest=True)
    replace_assets(version_release, version_uploads, lambda name: False, 'version')

    index_release = ensure_release(
        CATALOG_TAG, CATALOG_TAG, catalog_body(tag), make_latest=False
    )
    replace_assets(index_release, catalog_uploads, lambda name: True, 'catalog')

    checked_version = verify_release(tag, tag, version_uploads, True)
    checked_index = verify_release(CATALOG_TAG, CATALOG_TAG, catalog_uploads, True)
    print('version', version)
    print('release', checked_version['tag_name'], checked_version['name'])
    print('catalog', checked_index['tag_name'], checked_index['name'])
    print('draft', checked_version['draft'], 'prerelease', checked_version['prerelease'])
    print('catalog draft', checked_index['draft'], 'prerelease', checked_index['prerelease'])
    for asset in sorted(checked_version.get('assets', []), key=lambda x: x['name']):
        print('version asset', asset['name'], asset['size'])
    for asset in sorted(checked_index.get('assets', []), key=lambda x: x['name']):
        print('catalog asset', asset['name'], asset['size'])


if __name__ == '__main__':
    try:
        main()
    except Exception as err:
        print('ERROR: ' + str(err), file=sys.stderr)
        sys.exit(1)
