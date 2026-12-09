class FlashcardItem {
  FlashcardItem({
    required this.id,
    required this.frontText,
    required this.backText,
    this.frontHtml,
    this.backHtml,
    this.topicName,
    this.subjectName,
    this.isFree = false,
    this.programType,
  });

  final int id;
  final String frontText;
  final String backText;
  final String? frontHtml;
  final String? backHtml;
  final String? topicName;
  final String? subjectName;
  final bool isFree;
  final String? programType;

  factory FlashcardItem.fromJson(Map<String, dynamic> json) {
    final topic = json['Topic'] as Map<String, dynamic>?;
    final subject = json['Subject'] as Map<String, dynamic>?;
    return FlashcardItem(
      id: json['id'] as int,
      frontText: json['frontText'] as String? ?? '',
      backText: json['backText'] as String? ?? '',
      frontHtml: json['frontHtml'] as String?,
      backHtml: json['backHtml'] as String?,
      topicName: topic?['name'] as String?,
      subjectName: subject?['name'] as String?,
      isFree: json['isFree'] == true || topic?['isFree'] == true,
      programType: json['programType'] as String?,
    );
  }
}

class FlashcardDeck {
  FlashcardDeck({
    required this.key,
    required this.name,
    required this.cards,
  });

  final String key;
  final String name;
  final List<FlashcardItem> cards;

  int get count => cards.length;
}
