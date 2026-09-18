package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const testCredPlugin = "radar-test-cred-plugin"

func TestCommonPaths(t *testing.T) {
	home := t.TempDir()
	setHome(t, home)

	localBin := filepath.Join(home, ".local", "bin")
	localBinOther := filepath.Join(home, ".local", "bin-other")
	krewBin := filepath.Join(home, ".krew", "bin")
	goBin := filepath.Join(home, "go", "bin")
	gcloudBin := filepath.Join(home, "google-cloud-sdk", "bin")

	for _, dir := range []string{localBin, localBinOther, krewBin} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Dir(goBin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(goBin, []byte("not a directory"), 0o644); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", strings.Join([]string{localBinOther, krewBin}, string(os.PathListSeparator)))

	got := commonPaths()

	if !slices.Contains(got, localBin) {
		t.Errorf("commonPaths missing %q when PATH only has substring neighbor %q; got %q", localBin, localBinOther, got)
	}
	if slices.Contains(got, localBinOther) {
		t.Errorf("commonPaths included PATH neighbor %q; got %q", localBinOther, got)
	}
	if slices.Contains(got, krewBin) {
		t.Errorf("commonPaths included exact PATH entry %q; got %q", krewBin, got)
	}
	if slices.Contains(got, goBin) {
		t.Errorf("commonPaths included regular file %q; got %q", goBin, got)
	}
	if slices.Contains(got, gcloudBin) {
		t.Errorf("commonPaths included missing directory %q; got %q", gcloudBin, got)
	}
}

func TestEnrichEnv(t *testing.T) {
	t.Run("resolves plugin from supplemental dir", func(t *testing.T) {
		_, localBin := setupEnrichHome(t)
		capturedBin := mkdirTempBin(t)
		writeExecutable(t, filepath.Join(localBin, testCredPlugin), "#!/bin/sh\nexit 0\n")

		t.Setenv("PATH", mkdirTempBin(t))
		t.Setenv("SHELL", writeLoginShell(t, map[string]string{"PATH": capturedBin}))

		enrichEnv()

		got, err := exec.LookPath(testCredPlugin)
		if err != nil {
			t.Fatalf("LookPath(%q) after enrichEnv: %v (PATH=%q)", testCredPlugin, err, os.Getenv("PATH"))
		}
		if want := filepath.Join(localBin, testCredPlugin); got != want {
			t.Fatalf("LookPath(%q) = %q, want supplemental %q (PATH=%q)", testCredPlugin, got, want, os.Getenv("PATH"))
		}
	})

	t.Run("prefers captured PATH over supplemental", func(t *testing.T) {
		_, localBin := setupEnrichHome(t)
		capturedBin := mkdirTempBin(t)
		writeExecutable(t, filepath.Join(capturedBin, testCredPlugin), "#!/bin/sh\necho captured\n")
		writeExecutable(t, filepath.Join(localBin, testCredPlugin), "#!/bin/sh\necho supplemental\n")

		t.Setenv("PATH", mkdirTempBin(t))
		t.Setenv("SHELL", writeLoginShell(t, map[string]string{"PATH": capturedBin}))

		enrichEnv()

		entries := filepath.SplitList(os.Getenv("PATH"))
		if len(entries) == 0 || entries[0] != capturedBin {
			t.Fatalf("captured PATH not preserved at front: %q", os.Getenv("PATH"))
		}

		got, err := exec.LookPath(testCredPlugin)
		if err != nil {
			t.Fatalf("LookPath(%q): %v (PATH=%q)", testCredPlugin, err, os.Getenv("PATH"))
		}
		if want := filepath.Join(capturedBin, testCredPlugin); got != want {
			t.Fatalf("LookPath(%q) = %q, want captured %q (PATH=%q)", testCredPlugin, got, want, os.Getenv("PATH"))
		}
	})

	t.Run("failed shell preserves inherited PATH", func(t *testing.T) {
		_, localBin := setupEnrichHome(t)
		inherited := mkdirTempBin(t)
		t.Setenv("PATH", inherited)
		t.Setenv("SHELL", filepath.Join(t.TempDir(), "no-such-shell"))

		enrichEnv()

		assertInheritedThenSupplemental(t, inherited, localBin)
	})

	t.Run("empty capture preserves inherited PATH", func(t *testing.T) {
		_, localBin := setupEnrichHome(t)
		inherited := mkdirTempBin(t)
		t.Setenv("PATH", inherited)
		t.Setenv("SHELL", writeLoginShell(t, map[string]string{"PATH": ""}))

		enrichEnv()

		assertInheritedThenSupplemental(t, inherited, localBin)
	})

	t.Run("empty base PATH has no empty entry", func(t *testing.T) {
		_, localBin := setupEnrichHome(t)
		t.Setenv("PATH", "")
		t.Setenv("SHELL", filepath.Join(t.TempDir(), "no-such-shell"))

		enrichEnv()

		got := os.Getenv("PATH")
		if strings.HasPrefix(got, string(os.PathListSeparator)) {
			t.Fatalf("PATH %q starts with a list separator (current-directory search entry)", got)
		}
		entries := filepath.SplitList(got)
		for i, e := range entries {
			if e == "" {
				t.Fatalf("empty PATH entry at index %d in %q", i, got)
			}
		}
		if !slices.Contains(entries, localBin) {
			t.Fatalf("PATH %q missing supplemental %q", got, localBin)
		}
	})

	t.Run("repeated enrichment does not accumulate duplicates", func(t *testing.T) {
		_, localBin := setupEnrichHome(t)
		capturedBin := mkdirTempBin(t)
		t.Setenv("PATH", mkdirTempBin(t))
		t.Setenv("SHELL", writeLoginShell(t, map[string]string{"PATH": capturedBin}))

		enrichEnv()
		first := os.Getenv("PATH")
		enrichEnv()
		second := os.Getenv("PATH")
		if first != second {
			t.Fatalf("PATH changed on second enrichEnv:\n first=%q\nsecond=%q", first, second)
		}
		count := 0
		for _, e := range filepath.SplitList(first) {
			if e == localBin {
				count++
			}
		}
		if count != 1 {
			t.Fatalf("supplemental %q appears %d times in %q, want 1", localBin, count, first)
		}
	})

	t.Run("non-PATH vars keep process values and fill unset", func(t *testing.T) {
		setupEnrichHome(t)
		t.Setenv("PATH", mkdirTempBin(t))
		t.Setenv("AWS_PROFILE", "already-set")
		t.Setenv("AWS_DEFAULT_REGION", "")
		t.Setenv("SHELL", writeLoginShell(t, map[string]string{
			"PATH":               mkdirTempBin(t),
			"AWS_PROFILE":        "from-shell",
			"AWS_DEFAULT_REGION": "us-west-2",
		}))

		enrichEnv()

		if got := os.Getenv("AWS_PROFILE"); got != "already-set" {
			t.Errorf("AWS_PROFILE = %q, want process value %q", got, "already-set")
		}
		if got := os.Getenv("AWS_DEFAULT_REGION"); got != "us-west-2" {
			t.Errorf("AWS_DEFAULT_REGION = %q, want captured %q", got, "us-west-2")
		}
	})
}

func skipPOSIXFixtures(t *testing.T) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell and executable fixtures are not portable to Windows")
	}
}

func setupEnrichHome(t *testing.T) (home, localBin string) {
	t.Helper()
	home = t.TempDir()
	setHome(t, home)
	localBin = filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(localBin, 0o755); err != nil {
		t.Fatal(err)
	}
	return home, localBin
}

func mkdirTempBin(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "bin")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	return dir
}

func writeExecutable(t *testing.T, path, body string) {
	t.Helper()
	skipPOSIXFixtures(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
}

func writeLoginShell(t *testing.T, env map[string]string) string {
	t.Helper()
	skipPOSIXFixtures(t)
	path := filepath.Join(t.TempDir(), "radar-test-shell")
	var b strings.Builder
	b.WriteString("#!/bin/sh\n")
	for k, v := range env {
		b.WriteString("export " + k + "=" + strconv.Quote(v) + "\n")
	}
	b.WriteString(`
while [ "$#" -gt 0 ]; do
  case "$1" in
    -c)
      shift
      eval "$1"
      exit $?
      ;;
    -l|-i)
      shift
      ;;
    *)
      shift
      ;;
  esac
done
exit 1
`)
	if err := os.WriteFile(path, []byte(b.String()), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func assertInheritedThenSupplemental(t *testing.T, inherited, localBin string) {
	t.Helper()
	got := os.Getenv("PATH")
	entries := filepath.SplitList(got)
	if len(entries) == 0 || entries[0] != inherited {
		t.Fatalf("inherited PATH not preserved at front: %q", got)
	}
	if !slices.Contains(entries, localBin) {
		t.Fatalf("PATH %q missing supplemental %q", got, localBin)
	}
}
