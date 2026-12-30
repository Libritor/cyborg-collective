The brain data of this night, put here because the people in it asked for it: Steve Mann and Alexander Vicol.

Everything is as the headbands' app sent it, uncorrected. Nothing was filtered, filled in or re-timed, and a
message that never arrived is simply not here. Nothing in these files says how anyone slept.

<person>_eeg_<date>_<hour>h.jsonl.gz
    The raw trace, one clock hour to a file (hours are local, UTC-05:00). One JSON object to a line:
      at    when the message reached the computer that recorded the night (seconds since 1970, UTC)
      ts0   the sender's own clock for the message (milliseconds since 1970); it is uneven: do not time single
            samples by it
      fs    samples a second, as the app states it (256)
      ch    the electrodes, in the order of x: TP9, AF7, AF8, TP10 (behind the left ear, left and right forehead,
            behind the right ear)
      x     for each electrode, the samples of this message (16), in microvolts as the app reports them. The numbers
            carry the headband's own offset, and stand at the bottom or the top of its range where an electrode
            was not in contact.

<person>_bands.jsonl.gz
    Two kinds of line, told apart by t:
      t = "bands"    abs and rel: for each of delta, theta, alpha, beta, gamma, one number for each electrode of ch.
                     abs is the band power as the app gives it (a logarithm: values below zero occur), rel the
                     band's share of the five (they add up to 1 at each electrode). null where the app had no
                     number for that electrode.
      t = "quality"  hsi: the headband's own contact reading for each electrode (1 good, 2 fair, 4 poor);
                     score, tag and usable are the app's summary of it.
      at and ts are as above.

bands_per_minute.csv, minutes.json
    The numbers behind the picture on the page: for each person and each minute, the share of the power in each
    band (the median, over the minute's readings, of the mean over the electrodes that reported). Empty where
    fewer than 10 readings in the minute had two electrodes reporting.

<person>.png, <person>_blank.png
    The picture itself as two masks: a column a minute, a row a band (delta at the top), more opaque for a larger
    share; and the minutes that have no numbers.

Not here: pulse, the optical sensor, movement, the app's arousal estimate, and the name and battery of each device.
