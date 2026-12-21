#!/bin/bash

root_folder="$1"

./create-debian-package.sh "amd64" "/home/eric/Documents/software development/ebt-music-manager-build/ebt-music-manager-linux-x64" "${root_folder}"

./create-debian-package.sh "arm64" "/home/eric/Documents/software development/ebt-music-manager-build/ebt-music-manager-linux-arm64" "${root_folder}"
