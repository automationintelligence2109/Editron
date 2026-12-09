import unittest

from render import build_audio_only_filter


class BuildAudioOnlyFilterTest(unittest.TestCase):
    def test_builds_filter_for_one_keep_range(self):
        filter_complex = build_audio_only_filter([(0.0, 3.0)])

        self.assertIn("[0:a]asplit=1[as0]", filter_complex)
        self.assertEqual(filter_complex.count("atrim="), 1)
        self.assertIn("concat=n=1:v=0:a=1", filter_complex)
        self.assertIn("highpass=f=80", filter_complex)
        self.assertIn("loudnorm=I=-16.0:TP=-1.5:LRA=11", filter_complex)

    def test_builds_filter_for_two_keep_ranges(self):
        filter_complex = build_audio_only_filter([(0.0, 1.0), (2.0, 4.0)])

        self.assertIn("[0:a]asplit=2[as0][as1]", filter_complex)
        self.assertEqual(filter_complex.count("atrim="), 2)
        self.assertIn("concat=n=2:v=0:a=1", filter_complex)
        self.assertIn("highpass=f=80", filter_complex)
        self.assertIn("loudnorm=I=-16.0:TP=-1.5:LRA=11", filter_complex)

    def test_speed_change_adds_atempo(self):
        filter_complex = build_audio_only_filter([(0.0, 2.0)], speed=1.25)

        self.assertIn("[0:a]atempo=1.25,asplit=1[as0]", filter_complex)


if __name__ == "__main__":
    unittest.main()
