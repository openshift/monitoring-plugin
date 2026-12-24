package k8s

import (
	"strings"
	"testing"

	osmv1 "github.com/openshift/api/monitoring/v1"
	"github.com/prometheus/prometheus/model/relabel"
	"github.com/stretchr/testify/require"

	"github.com/openshift/monitoring-plugin/pkg/managementlabels"
)

// TestToPromRelabelConfig_PreservesHashModModulus pins the regression behind
// the drop-path panic: a HashMod config in another AlertRelabelConfig used
// to lose its modulus in conversion, and the pipeline walk then divided the
// hash by zero instead of reporting a conflict.
func TestToPromRelabelConfig_PreservesHashModModulus(t *testing.T) {
	cfg := osmv1.RelabelConfig{
		SourceLabels: []osmv1.LabelName{"cluster"},
		TargetLabel:  "shard",
		Modulus:      100,
		Action:       "HashMod",
	}

	promCfg, err := ToPromRelabelConfig(cfg)

	require.NoError(t, err)
	require.Equal(t, relabel.HashMod, promCfg.Action)
	require.Equal(t, uint64(100), promCfg.Modulus)
}

func TestToPromRelabelConfig_RejectsInvalidConfigs(t *testing.T) {
	cfg := osmv1.RelabelConfig{
		SourceLabels: []osmv1.LabelName{"cluster"},
		TargetLabel:  "shard",
		Action:       "HashMod",
	}

	_, err := ToPromRelabelConfig(cfg)

	require.Error(t, err)
	require.Contains(t, err.Error(), "modulus")
}

func TestBuildRuleStamp_PinsID(t *testing.T) {
	stamp, err := BuildRuleStamp("StorageSlow", map[string]string{"team": "storage"}, "id-1")

	require.NoError(t, err)
	require.Equal(t, "Replace", stamp.Action)
	require.Equal(t, AlertRuleLabelId, stamp.TargetLabel)
	require.Equal(t, "id-1", stamp.Replacement)
	require.Equal(t, []osmv1.LabelName{managementlabels.AlertNameLabel, "team"}, stamp.SourceLabels)
	require.Equal(t, "^StorageSlow;storage$", stamp.Regex)
}

func TestBuildRuleStamp_RejectsLabelsBeyondRegexLimit(t *testing.T) {
	long := strings.Repeat("a", StampRegexLimit)

	stamp, err := BuildRuleStamp("StorageSlow", map[string]string{"annotation": long}, "id-1")

	require.Error(t, err)
	// The message must point at the API limit so the failing write is
	// understandable without reading the source.
	require.Contains(t, err.Error(), "AlertRelabelConfig")
	require.Equal(t, osmv1.RelabelConfig{}, stamp)
}
